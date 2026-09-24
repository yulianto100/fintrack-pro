import { createHash } from 'node:crypto'
import { getAdminDatabase } from '@/lib/firebase-admin'
import type { Notification } from '@/types'

type NotificationDraft = Omit<Notification, 'id' | 'userId' | 'read' | 'createdAt'>

export async function persistNotification(
  userId: string,
  data: NotificationDraft,
): Promise<string> {
  const db = getAdminDatabase()
  const ref = db.ref(`users/${userId}/notifications`).push()
  const id = ref.key!
  const notification: Notification = {
    ...data,
    id,
    userId,
    read: false,
    createdAt: new Date().toISOString(),
  }

  await ref.set(notification)
  return id
}

/**
 * Idempotent notification write keyed by `dedupeKey`.
 * The dedupe claim lives on the small `notificationIndex` node — NOT the whole
 * user tree — so concurrent writes elsewhere under users/{userId} (e.g. the
 * user saving a transaction while a cron runs) can no longer abort the claim
 * and silently drop the notification.
 */
export async function persistNotificationOnce(
  userId: string,
  dedupeKey: string,
  data: NotificationDraft,
): Promise<string | null> {
  const db = getAdminDatabase()
  const hash = createHash('sha256').update(dedupeKey).digest('hex').slice(0, 32)
  const id = `dedupe_${hash}`
  const at = new Date().toISOString()
  const indexRef = db.ref(`users/${userId}/notificationIndex`)

  const pruneBefore = Date.now() - 90 * 24 * 60 * 60 * 1000
  const claim = await indexRef.transaction((current) => {
    if (current?.[dedupeKey] || current?.[hash]) return undefined
    // Opportunistic pruning: drop claims older than 90 days so the index
    // cannot grow forever (a claim only needs to outlive its dedupe window).
    const next: Record<string, { id: string; at: string }> = {}
    for (const [key, entry] of Object.entries(current || {})) {
      const at = Date.parse((entry as { at?: string })?.at || '')
      if (!Number.isFinite(at) || at >= pruneBefore) next[key] = entry as { id: string; at: string }
    }
    next[hash] = { id, at }
    return next
  })
  if (!claim.committed) return null

  try {
    await db.ref(`users/${userId}/notifications/${id}`).set({
      ...data,
      id,
      userId,
      read: false,
      createdAt: at,
    })
  } catch (err) {
    // Release the claim so a later run can retry instead of losing the notification.
    await indexRef.child(hash).remove().catch(() => {})
    throw err
  }

  return id
}
