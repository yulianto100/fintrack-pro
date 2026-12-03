import { randomUUID } from 'node:crypto'
import type { getAdminDatabase } from './firebase-admin'
import { claimIdentity } from './identity-claim'
import { emailHashKey, legacyEmailKey, findDuplicateEmailUid } from './email-index'

export class FirstPasswordError extends Error {
  constructor(message: string, public status = 409) { super(message) }
}

export async function installFirstPassword(
  db: ReturnType<typeof getAdminDatabase>, userId: string, passwordHash: string,
  completion?: { username: string; email: string },
) {
  const token = randomUUID()
  const userRef = db.ref(`users/${userId}`)
  const emailOf = (user: { auth?: { email?: string }; profile?: { email?: string } }) => {
    const email = user.auth?.email || user.profile?.email
    return typeof email === 'string' ? email.trim().toLowerCase() : ''
  }
  const leased = await userRef.transaction((current) => {
    if (current === null) return current
    if ((current.profile?.id !== userId && current.auth?.uid !== userId) || current.auth?.passwordHash ||
        (completion && current.profile?.profileCompleted === true) || !emailOf(current) ||
        (completion && emailOf(current) !== completion.email.trim().toLowerCase()) ||
        current.profileCompletionClaim?.expiresAt > Date.now()) return undefined
    return { ...current, profileCompletionClaim: { token, expiresAt: Date.now() + 300_000 } }
  })
  if (!leased.committed || leased.snapshot.child('profileCompletionClaim/token').val() !== token)
    throw new FirstPasswordError('Akun tidak tersedia, sudah memiliki password, atau sedang diproses')

  const original = leased.snapshot.val()
  const email = emailOf(original)
  const version = Number(original.auth?.sessionVersion || 0)
  let identity: Awaited<ReturnType<typeof claimIdentity>> = null
  try {
    const duplicate = await findDuplicateEmailUid(db, email)
    if (duplicate && duplicate !== userId) throw new FirstPasswordError('Email sudah digunakan akun lain')
    identity = await claimIdentity(db, userId, email, completion?.username)
    if (!identity) throw new FirstPasswordError('Email atau username sudah digunakan')

    const publishIndex = async (path: string) => {
      const result = await db.ref(path).transaction((current) => current === null || current === userId ? userId : undefined)
      return result.committed
    }
    if (completion && !await publishIndex(`usernameIndex/${completion.username}`))
      throw new FirstPasswordError('Username sudah digunakan')
    if (!await publishIndex(`emailIndex/${emailHashKey(email)}`)) throw new FirstPasswordError('Email sudah digunakan akun lain')
    await publishIndex(`emailIndex/${legacyEmailKey(email)}`)
    await db.ref().update(identity.activeUpdates())

    const result = await userRef.transaction((current) => {
      if (current === null) return current
      if ((current.profile?.id !== userId && current.auth?.uid !== userId) || current.auth?.passwordHash ||
          current.profileCompletionClaim?.token !== token || current.profileCompletionClaim.expiresAt <= Date.now() ||
          emailOf(current) !== email || Number(current.auth?.sessionVersion || 0) !== version ||
          (completion && current.profile?.profileCompleted === true)) return undefined
      const now = new Date().toISOString()
      const next = { ...current, auth: { ...(current.auth || {}), passwordHash, email, updatedAt: now,
        ...(completion ? { uid: userId, username: completion.username, provider: 'google+credentials' }
          : { sessionVersion: Math.max(Date.now(), version + 1) }),
      } }
      if (completion) next.profile = { ...(current.profile || {}), name: completion.username, hasCredentials: true, profileCompleted: true, updatedAt: now }
      delete next.profileCompletionClaim
      return next
    })
    if (!result.committed || result.snapshot.child('auth/passwordHash').val() !== passwordHash)
      throw new FirstPasswordError('Akun atau sesi berubah; login ulang sebelum memasang password')
  } catch (error) {
    await identity?.release().catch(() => {})
    throw error
  } finally {
    await userRef.transaction((current) => {
      if (current?.profileCompletionClaim?.token !== token) return current
      const next = { ...current }
      delete next.profileCompletionClaim
      return next
    }).catch(() => {})
  }
}
