import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { claimIdentity } from '@/lib/identity-claim'
import { findDuplicateEmailUid, emailHashKey, legacyEmailKey } from '@/lib/email-index'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'

export async function POST(request: Request) {
  try {
    const session = await getServerSession(authOptions)
    const userId  = session?.user?.id
    if (!userId || userId === 'undefined') {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    }
    if (session.user.provider !== 'google') {
      return NextResponse.json({ success: false, error: 'Profil hanya dapat dilengkapi dari sesi Google' }, { status: 403 })
    }

    const { username, password } = await request.json()

    // Validate
    if (!username?.trim())
      return NextResponse.json({ success: false, error: 'Username wajib diisi' }, { status: 400 })
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username.trim()))
      return NextResponse.json({ success: false, error: 'Username tidak valid' }, { status: 400 })
    if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 72)
      return NextResponse.json({ success: false, error: 'Password harus teks maksimal 72 byte' }, { status: 400 })
    if (!password || password.length < 8)
      return NextResponse.json({ success: false, error: 'Password minimal 8 karakter' }, { status: 400 })

    const db    = getAdminDatabase()
    const uname = username.trim()

    const passwordHash = await bcrypt.hash(password, 12)
    const email        = session.user?.email || ''
    if (!email)
      return NextResponse.json({ success: false, error: 'Email sesi tidak valid' }, { status: 400 })
    const normEmail    = email.toLowerCase()
    const legacyKey    = legacyEmailKey(normEmail)

    const completionToken = randomUUID()
    const userRef = db.ref(`users/${userId}`)
    const completionClaim = await userRef.transaction((current) => {
      // The optimistic pass always sees null; aborting there would stop the
      // transaction before it ever reads the server value.
      if (current === null) return current
      if (current.profile?.profileCompleted === true || current.auth?.passwordHash) return undefined
      const now = Date.now()
      if (current.profileCompletionClaim?.expiresAt > now) return undefined
      return {
        ...current,
        profileCompletionClaim: { token: completionToken, expiresAt: now + 300_000 },
      }
    })
    if (!completionClaim.committed)
      return NextResponse.json({ success: false, error: 'Profil sudah dilengkapi atau sedang diproses' }, { status: 409 })

    const releaseCompletionClaim = async () => {
      await userRef.transaction((current) => {
        if (current?.profileCompletionClaim?.token !== completionToken) return current
        const next = { ...current }
        delete next.profileCompletionClaim
        return next
      })
    }

    const [existingUsername, duplicateEmailUid, legacyIdx] = await Promise.all([
      db.ref(`usernameIndex/${uname}`).get(),
      findDuplicateEmailUid(db, normEmail),
      db.ref(`emailIndex/${legacyKey}`).get(),
    ])
    if (existingUsername.exists() && existingUsername.val() !== userId) {
      await releaseCompletionClaim().catch(() => {})
      return NextResponse.json({ success: false, error: 'Username sudah digunakan' }, { status: 409 })
    }
    if (duplicateEmailUid && duplicateEmailUid !== userId) {
      await releaseCompletionClaim().catch(() => {})
      return NextResponse.json({ success: false, error: 'Email sudah digunakan akun lain' }, { status: 409 })
    }

    let identityClaim
    try {
      identityClaim = await claimIdentity(db, userId, email.toLowerCase(), uname)
    } catch (error) {
      await releaseCompletionClaim().catch(() => {})
      throw error
    }
    if (!identityClaim) {
      await releaseCompletionClaim().catch(() => {})
      return NextResponse.json({ success: false, error: 'Email atau username sudah digunakan' }, { status: 409 })
    }

    try {
      const now = new Date().toISOString()
      await db.ref().update({
        [`users/${userId}/auth`]: {
          uid: userId,
          username: uname,
          email: email.toLowerCase(),
          passwordHash,
          provider: 'google+credentials',
          updatedAt: now,
        },
        [`usernameIndex/${uname}`]: userId,
        [`emailIndex/${emailHashKey(normEmail)}`]: userId,
        ...(!legacyIdx.exists() || legacyIdx.val() === userId ? { [`emailIndex/${legacyKey}`]: userId } : {}),
        [`users/${userId}/profile/name`]: uname,
        [`users/${userId}/profile/hasCredentials`]: true,
        [`users/${userId}/profile/profileCompleted`]: true,
        [`users/${userId}/profile/updatedAt`]: now,
        [`users/${userId}/profileCompletionClaim`]: null,
        ...identityClaim.activeUpdates(),
      })
    } catch (error) {
      await Promise.allSettled([identityClaim.release(), releaseCompletionClaim()])
      throw error
    }

    return NextResponse.json({ success: true })
  } catch (err) {
    console.error('[complete-profile]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
