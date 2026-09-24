import { createHash } from 'node:crypto'
import type { getAdminDatabase } from './firebase-admin'

type Database = ReturnType<typeof getAdminDatabase>

/**
 * Legacy email→index encoding. Ambiguous: dots and literal `_dot_`/`_at_`
 * sequences collide, so it is kept only for backward compatibility with
 * accounts created before the hash key existed.
 */
export function legacyEmailKey(email: string): string {
  return email.toLowerCase().trim().replace(/\./g, '_dot_').replace(/@/g, '_at_')
}

/** Collision-free index key (sha256 prefix). */
export function emailHashKey(email: string): string {
  return `h_${createHash('sha256').update(email.toLowerCase().trim()).digest('hex').slice(0, 40)}`
}

async function emailMatches(db: Database, uid: string, normalized: string): Promise<boolean> {
  const snap = await db.ref(`users/${uid}/auth/email`).get()
  if (snap.exists()) return String(snap.val() || '').toLowerCase() === normalized
  const profSnap = await db.ref(`users/${uid}/profile/email`).get()
  return profSnap.exists() && String(profSnap.val() || '').toLowerCase() === normalized
}

/**
 * Resolve a uid from emailIndex. Hash key first; the legacy key is only
 * trusted when the stored email actually matches, so two addresses that
 * collide on the legacy encoding can never log into each other's account.
 */
export async function lookupEmailUid(db: Database, email: string): Promise<string | null> {
  const normalized = email.toLowerCase().trim()
  const hashSnap = await db.ref(`emailIndex/${emailHashKey(normalized)}`).get()
  if (hashSnap.exists()) return hashSnap.val() as string

  const legacySnap = await db.ref(`emailIndex/${legacyEmailKey(normalized)}`).get()
  if (!legacySnap.exists()) return null
  const uid = legacySnap.val() as string
  return (await emailMatches(db, uid, normalized)) ? uid : null
}

/**
 * Duplicate check for registration/complete-profile. Returns the uid that
 * already owns this email, or null. Legacy entries are only treated as a
 * duplicate when the stored email actually matches.
 */
export async function findDuplicateEmailUid(db: Database, email: string): Promise<string | null> {
  return lookupEmailUid(db, email)
}
