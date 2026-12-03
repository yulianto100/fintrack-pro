import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'

async function getUserId() {
  try {
    const s = await getServerSession(authOptions)
    const id = s?.user?.id
    if (!id || id === 'undefined') return null
    return id
  } catch { return null }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
  try {
    const body = await request.json() as Record<string, unknown>
    // Whitelist mutable fields — a raw spread lets a client rewrite id/userId
    // or drop arbitrary keys into the node.
    const updates: Record<string, unknown> = {}
    if (typeof body.title === 'string' && body.title.trim()) updates.title = body.title.trim()
    if (body.targetAmount !== undefined) {
      const n = Number(body.targetAmount)
      if (!Number.isFinite(n) || n < 0) return NextResponse.json({ success: false, error: 'Target tidak valid' }, { status: 400 })
      updates.targetAmount = n
    }
    if (body.currentAmount !== undefined) {
      const n = Number(body.currentAmount)
      if (!Number.isFinite(n) || n < 0) return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
      updates.currentAmount = n
    }
    if (typeof body.icon === 'string') updates.icon = body.icon
    if (typeof body.color === 'string') updates.color = body.color
    if (Object.keys(updates).length === 0)
      return NextResponse.json({ success: false, error: 'Tidak ada perubahan valid' }, { status: 400 })
    await getAdminDatabase().ref(`users/${userId}/goals/${(await params).id}`).update({ ...updates, updatedAt: new Date().toISOString() })
    return NextResponse.json({ success: true })
  } catch (err) { return NextResponse.json({ success: false, error: String(err) }, { status: 500 }) }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
  try {
    await getAdminDatabase().ref(`users/${userId}/goals/${(await params).id}`).remove()
    return NextResponse.json({ success: true })
  } catch (err) { return NextResponse.json({ success: false, error: String(err) }, { status: 500 }) }
}
