import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import bcrypt from 'bcryptjs'
import { consumeRateLimit } from '@/lib/rate-limit'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

/**
 * POST /api/profile/change-password
 * Changes an existing password. Works for ALL users who have a password set
 * (including Google users who previously used /api/profile/set-password).
 */
export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { currentPassword, newPassword } = await request.json()

    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' ||
        Buffer.byteLength(newPassword, 'utf8') > 72)
      return NextResponse.json({ success: false, error: 'Password harus teks maksimal 72 byte' }, { status: 400 })
    if (!currentPassword || !newPassword)
      return NextResponse.json({ success: false, error: 'Semua field wajib diisi' }, { status: 400 })
    if (newPassword.length < 8)
      return NextResponse.json({ success: false, error: 'Password baru minimal 8 karakter' }, { status: 400 })

    if (!await consumeRateLimit('password-change', userId, 10))
      return NextResponse.json({ success: false, error: 'Terlalu banyak percobaan, coba lagi dalam 15 menit' }, { status: 429 })
    const db       = getAdminDatabase()
    const authRef = db.ref(`users/${userId}/auth`)
    const authSnap = await authRef.get()

    // auth node might not exist for pure Google users who never set a password
    if (!authSnap.exists())
      return NextResponse.json({ success: false, error: 'Akun ini belum memiliki password. Gunakan Set Password.' }, { status: 400 })

    const auth = authSnap.val() as { passwordHash?: string; sessionVersion?: number }
    if (!auth.passwordHash)
      return NextResponse.json({ success: false, error: 'Akun ini belum memiliki password. Gunakan Set Password.' }, { status: 400 })

    const valid = await bcrypt.compare(currentPassword, auth.passwordHash)
    if (!valid)
      return NextResponse.json({ success: false, error: 'Password saat ini salah' }, { status: 400 })

    const newHash = await bcrypt.hash(newPassword, 12)
    const version = Number(auth.sessionVersion || 0)
    const result = await authRef.transaction((current) => {
      if (current === null) return current
      if (current.passwordHash !== auth.passwordHash || Number(current.sessionVersion || 0) !== version) return undefined
      return { ...current, passwordHash: newHash, sessionVersion: Math.max(Date.now(), version + 1), updatedAt: new Date().toISOString() }
    })
    if (!result.committed || !result.snapshot.exists())
      return NextResponse.json({ success: false, error: 'Kredensial berubah; login ulang sebelum mengubah password' }, { status: 409 })

    return NextResponse.json({ success: true })
  } catch (err) {
    console.error('[POST /api/profile/change-password]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
