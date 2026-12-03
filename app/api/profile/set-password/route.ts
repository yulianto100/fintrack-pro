import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import bcrypt from 'bcryptjs'
import { FirstPasswordError, installFirstPassword } from '@/lib/first-password'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

/**
 * POST /api/profile/set-password
 * Allows any user (including Google-only users) to SET a NEW password.
 * - If user already has a password → returns error (use change-password instead)
 * - If user has no password → creates one and sets auth.hasPassword = true
 */
export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { newPassword, confirmPassword } = await request.json()

    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string' || Buffer.byteLength(newPassword, 'utf8') > 72)
      return NextResponse.json({ success: false, error: 'Password harus teks maksimal 72 byte' }, { status: 400 })
    if (!newPassword || !confirmPassword)
      return NextResponse.json({ success: false, error: 'Semua field wajib diisi' }, { status: 400 })
    if (newPassword.length < 8)
      return NextResponse.json({ success: false, error: 'Password minimal 8 karakter' }, { status: 400 })
    if (newPassword !== confirmPassword)
      return NextResponse.json({ success: false, error: 'Konfirmasi password tidak cocok' }, { status: 400 })

    const db       = getAdminDatabase()
    const authSnap = await db.ref(`users/${userId}/auth`).get()
    const auth     = authSnap.exists() ? authSnap.val() : {}

    // If auth node already has a password hash, user should use change-password
    if (auth.passwordHash)
      return NextResponse.json({ success: false, error: 'Akun sudah memiliki password. Gunakan Ubah Password.' }, { status: 400 })

    const passwordHash = await bcrypt.hash(newPassword, 12)
    await installFirstPassword(db, userId, passwordHash)

    return NextResponse.json({ success: true, message: 'Password berhasil di-set! Sekarang kamu bisa login dengan email & password.' })
  } catch (err) {
    if (err instanceof FirstPasswordError) return NextResponse.json({ success: false, error: err.message }, { status: err.status })
    console.error('[POST /api/profile/set-password]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
