import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
  try {
    const body = await request.json() as Record<string, unknown>
    const db   = getAdminDatabase()
    const catId = (await params).id

    // Whitelist mutable fields — type is NOT mutable (transactions reference
    // it for summary math); id/userId/createdAt are server-owned.
    const updates: Record<string, unknown> = {}
    if (typeof body.name === 'string' && body.name.trim()) updates.name = body.name.trim()
    if (typeof body.icon === 'string') updates.icon = body.icon
    if (typeof body.color === 'string') updates.color = body.color
    if (Object.keys(updates).length === 0)
      return NextResponse.json({ success: false, error: 'Tidak ada perubahan valid' }, { status: 400 })

    const atomic: Record<string, unknown> = Object.fromEntries(
      Object.entries({ ...updates, updatedAt: new Date().toISOString() }).map(([key, value]) => [`users/${userId}/categories/${catId}/${key}`, value]),
    )

    // If name or icon changed, cascade-update all transactions using this category
    const nameChanged = updates.name !== undefined
    const iconChanged = updates.icon !== undefined
    if (nameChanged || iconChanged) {
      const txSnap = await db.ref(`users/${userId}/transactions`).get()
      if (txSnap.exists()) {
        txSnap.forEach((child) => {
          if (child.val()?.categoryId === catId) {
            if (nameChanged) atomic[`users/${userId}/transactions/${child.key}/categoryName`] = updates.name
            if (iconChanged) atomic[`users/${userId}/transactions/${child.key}/categoryIcon`] = updates.icon
            atomic[`users/${userId}/transactions/${child.key}/updatedAt`] = new Date().toISOString()
          }
        })
      }
    }

    await db.ref().update(atomic)
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
  try {
    const db = getAdminDatabase()
    await db.ref(`users/${userId}/categories/${(await params).id}`).remove()
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
