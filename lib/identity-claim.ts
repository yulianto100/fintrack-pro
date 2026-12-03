import { createHash, randomUUID } from 'node:crypto'
import { getAdminDatabase } from './firebase-admin'

type Database = ReturnType<typeof getAdminDatabase>
type Kind = 'emails' | 'usernames'
type Claim = { uid: string; owner: string; status: 'pending' | 'active'; expiresAt?: number; updatedAt: number }

function key(kind: Kind, value: string): string {
  const normalized = value.normalize('NFKC')
  return createHash('sha256').update(`${kind}\0${kind === 'emails' ? normalized.toLowerCase() : normalized}`).digest('hex')
}

export async function claimIdentity(db: Database, uid: string, email: string, username?: string) {
  const owner = randomUUID()
  const now = Date.now()
  const keys: [Kind, string][] = [['emails', key('emails', email)]]
  if (username) keys.push(['usernames', key('usernames', username)])
  const ref = db.ref('identityClaims')
  const result = await ref.transaction((current) => {
    const state = current && typeof current === 'object' ? { ...current } : {}
    for (const [kind, claimKey] of keys) {
      const existing = state[kind]?.[claimKey] as Claim | undefined
      if (existing && existing.uid !== uid && (existing.status === 'active' || Number(existing.expiresAt || 0) > now)) {
        return undefined
      }
    }
    for (const [kind, claimKey] of keys) {
      state[kind] = { ...(state[kind] || {}) }
      state[kind][claimKey] = { uid, owner, status: 'pending', expiresAt: now + 300_000, updatedAt: now }
    }
    return state
  })
  if (!result.committed) return null

  return {
    async activate(): Promise<boolean> {
      const result = await ref.transaction((current) => {
        if (current === null) return current
        const state = { ...current }
        for (const [kind, claimKey] of keys) {
          const claim = state[kind]?.[claimKey] as Claim | undefined
          if (!claim || claim.owner !== owner || claim.uid !== uid) return undefined
        }
        for (const [kind, claimKey] of keys) {
          state[kind] = { ...(state[kind] || {}) }
          state[kind][claimKey] = { ...state[kind][claimKey], status: 'active', updatedAt: Date.now() }
        }
        return state
      })
      return result.committed && keys.every(([kind, claimKey]) => {
        const claim = result.snapshot.child(`${kind}/${claimKey}`).val() as Claim | null
        return claim?.owner === owner && claim.uid === uid && claim.status === 'active'
      })
    },
    activeUpdates(): Record<string, Claim> {
      return Object.fromEntries(keys.map(([kind, claimKey]) => [
        `identityClaims/${kind}/${claimKey}`,
        { uid, owner, status: 'active', updatedAt: Date.now() },
      ]))
    },
    async release(): Promise<void> {
      await ref.transaction((current) => {
        if (!current || typeof current !== 'object') return current
        const state = { ...current }
        for (const [kind, claimKey] of keys) {
          if (state[kind]?.[claimKey]?.owner === owner && state[kind][claimKey].status === 'pending') {
            state[kind] = { ...state[kind] }
            delete state[kind][claimKey]
            if (Object.keys(state[kind]).length === 0) delete state[kind]
          }
        }
        return Object.keys(state).length === 0 ? null : state
      })
    },
  }
}