import { NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { consumeRateLimit, requestIp } from '@/lib/rate-limit'
import { randomUUID } from 'node:crypto'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { ensureUserSetup } from '@/lib/auth'
import { claimIdentity } from '@/lib/identity-claim'
import { findDuplicateEmailUid, emailHashKey, legacyEmailKey } from '@/lib/email-index'

export async function POST(request: Request) {
  try {
    const { username, email, password } = await request.json()

    // ── Validate ──
    if (!username?.trim())
      return NextResponse.json({ success: false, error: 'Username wajib diisi' }, { status: 400 })
    if (!email?.trim())
      return NextResponse.json({ success: false, error: 'Email wajib diisi' }, { status: 400 })
    if (!password)
      return NextResponse.json({ success: false, error: 'Password wajib diisi' }, { status: 400 })
    if (password.length < 8)
      return NextResponse.json({ success: false, error: 'Password minimal 8 karakter' }, { status: 400 })
    if (Buffer.byteLength(password, 'utf8') > 72)
      return NextResponse.json({ success: false, error: 'Password terlalu panjang (maks 72 byte)' }, { status: 400 })
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return NextResponse.json({ success: false, error: 'Format email tidak valid' }, { status: 400 })
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username.trim()))
      return NextResponse.json({ success: false, error: 'Username hanya huruf, angka, _ (3-20 karakter)' }, { status: 400 })

    if (!await consumeRateLimit('register', requestIp(request.headers), 10))
      return NextResponse.json({ success: false, error: 'Terlalu banyak percobaan, coba lagi dalam 15 menit' }, { status: 429 })
    const db    = getAdminDatabase()
    const norm  = email.toLowerCase().trim()
    const uname = username.trim()

    // ── Cek duplikat menggunakan flat index (tidak butuh Firebase index rules) ──
    // Email index: emailIndex/{encoded_email} = uid
    // Username index: usernameIndex/{username} = uid
    const legacyKey = legacyEmailKey(norm)

    const [duplicateUid, usernameIdx, legacyIdx] = await Promise.all([
      findDuplicateEmailUid(db, norm),
      db.ref(`usernameIndex/${uname}`).get(),
      db.ref(`emailIndex/${legacyKey}`).get(),
    ])

    // Single message for both collisions — distinguishing "email taken" from
    // "username taken" lets an attacker enumerate registered accounts.
    if (duplicateUid || usernameIdx.exists())
      return NextResponse.json({ success: false, error: 'Email atau username sudah digunakan' }, { status: 409 })

    // ── Buat user ──
    const uid          = `u_${randomUUID()}`
    const passwordHash = await bcrypt.hash(password, 12)

    const identityClaim = await claimIdentity(db, uid, norm, uname)
    if (!identityClaim)
      return NextResponse.json({ success: false, error: 'Email atau username sudah digunakan' }, { status: 409 })

    // Publish indexes with compare-and-set transactions. A writer whose claim
    // expired can resume after another registration completed; it must never
    // overwrite the winner's canonical indexes.
    const published: string[] = []
    const publish = async (path: string) => {
      const result = await db.ref(path).transaction(current => current === null || current === uid ? uid : undefined)
      if (!result.committed) return false
      published.push(path)
      return true
    }
    const rollback = async () => {
      for (const path of published) {
        await db.ref(path).transaction(current => current === uid ? null : current).catch(() => {})
      }
      await db.ref(`users/${uid}/auth`).remove().catch(() => {})
    }

    try {
      await db.ref().update({
        [`users/${uid}/auth`]: {
          uid, username: uname, email: norm, passwordHash, hasPassword: true,
          createdAt: new Date().toISOString(),
        },
      })

      const emailHashPath = `emailIndex/${emailHashKey(norm)}`
      const legacyPath = `emailIndex/${legacyKey}`
      // Hash key is collision-free; the legacy key is kept for old lookups
      // but only written when no other account already holds it.
      const publishedAll = await publish(emailHashPath) && await publish(`usernameIndex/${uname}`)
      if (publishedAll && !legacyIdx.exists()) await publish(legacyPath)
      if (!publishedAll || !await identityClaim.activate()) {
        await rollback()
        await identityClaim.release().catch(() => {})
        return NextResponse.json({ success: false, error: 'Email atau username sudah digunakan' }, { status: 409 })
      }
    } catch (error) {
      await rollback()
      await identityClaim.release().catch(() => {})
      throw error
    }

    await ensureUserSetup(uid, { email: norm, name: uname, image: null })

    return NextResponse.json({
      success: true,
      message: 'Akun berhasil dibuat! Silakan login menggunakan email atau username.',
    })
  } catch (err) {
    console.error('[POST /api/auth/register]', err)
    return NextResponse.json({ success: false, error: `Server error: ${String(err)}` }, { status: 500 })
  }
}
