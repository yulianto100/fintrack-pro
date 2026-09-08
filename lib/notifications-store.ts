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

export async function persistNotificationOnce(
  userId: string,
  dedupeKey: string,
  data: NotificationDraft,
): Promise<string | null> {
  const db = getAdminDatabase()
  const hash = createHash('sha256').update(dedupeKey).digest('hex').slice(0, 32)
  const id = `dedupe_${hash}`
  const at = new Date().toISOString()
  const userRef = db.ref(`users/${userId}`)
  const result = await userRef.transaction((current) => {
    if (!current) return undefined
    if (current.notificationIndex?.[dedupeKey] || current.notificationIndex?.[hash]) return undefined
    return {
      ...current,
      notifications: {
        ...(current.notifications || {}),
        [id]: { ...data, id, userId, read: false, createdAt: at },
      },
      notificationIndex: {
        ...(current.notificationIndex || {}),
        [hash]: { id, at },
      },
    }
  })
  return result.committed ? id : null
}
