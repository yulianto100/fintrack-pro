import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch {
    return null
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const db = getAdminDatabase()
    const id = (await params).id
    await db.ref(`users/${userId}/notifications/${id}`).remove()
    // Keep the dedupe index from growing forever: drop the matching claim.
    if (id.startsWith('dedupe_')) {
      await db.ref(`users/${userId}/notificationIndex/${id.slice('dedupe_'.length)}`).remove().catch(() => {})
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    console.error('[DELETE /api/notifications/[id]]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
