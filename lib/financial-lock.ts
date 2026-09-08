import { randomUUID } from 'node:crypto'
import { getAdminDatabase } from '@/lib/firebase-admin'

type Database = ReturnType<typeof getAdminDatabase>

export async function acquireFinancialLocks(
  db: Database,
  userId: string,
  resources: string[],
): Promise<(() => Promise<void>) | null> {
  const keys = [...new Set(resources)].sort().map((resource) =>
    Buffer.from(resource).toString('base64url')
  )
  if (keys.length === 0) return async () => {}

  const token = randomUUID()
  const lockRef = db.ref(`users/${userId}/locks/financial`)
  const result = await lockRef.transaction((current) => {
    const now = Date.now()
    const locks = current && typeof current === 'object' ? { ...current } : {}
    for (const key of keys) {
      if (locks[key]?.expiresAt > now) return undefined
    }
    for (const key of keys) locks[key] = { token, expiresAt: now + 300_000 }
    return locks
  })
  if (!result.committed) return null

  return async () => {
    await lockRef.transaction((current) => {
      if (!current || typeof current !== 'object') return current
      const locks = { ...current }
      for (const key of keys) {
        if (locks[key]?.token === token) delete locks[key]
      }
      return Object.keys(locks).length > 0 ? locks : null
    })
  }
}