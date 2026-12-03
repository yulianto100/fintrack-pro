import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { FirstPasswordError, installFirstPassword } from '@/lib/first-password'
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
    await installFirstPassword(db, userId, passwordHash, { username: uname, email })

    return NextResponse.json({ success: true })
  } catch (err) {
    if (err instanceof FirstPasswordError) return NextResponse.json({ success: false, error: err.message }, { status: err.status })
    console.error('[complete-profile]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
