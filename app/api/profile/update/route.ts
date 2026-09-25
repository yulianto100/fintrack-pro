import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export async function PATCH(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { name } = await request.json()
    const trimmed = typeof name === 'string' ? name.trim() : ''
    if (!trimmed) return NextResponse.json({ success: false, error: 'Nama tidak boleh kosong' }, { status: 400 })
    // Cap length — the name rides in every session token and list render.
    if (trimmed.length > 60) return NextResponse.json({ success: false, error: 'Nama maksimal 60 karakter' }, { status: 400 })

    const db = getAdminDatabase()

    // Display name is independent from the immutable login username.
    await db.ref(`users/${userId}/profile`).update({
      name: trimmed,
      updatedAt: new Date().toISOString(),
    })

    // Return the updated name so client can refresh session token
    return NextResponse.json({ success: true, data: { name: trimmed } })
  } catch (err) {
    console.error('[PATCH /api/profile/update]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

// Allow POST as well (some clients prefer it)
export { PATCH as POST }
