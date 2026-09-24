import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import type { NetWorthSnapshot } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

// GET /api/net-worth-history?limit=30
export async function GET(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  const rawLimit = Number(new URL(request.url).searchParams.get('limit'))
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 365) : 30

  try {
    const db   = getAdminDatabase()
    const snap = await db.ref(`users/${userId}/netWorthHistory`).get()

    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })

    const snaps: NetWorthSnapshot[] = Object.values(snap.val())
    snaps.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

    return NextResponse.json({ success: true, data: snaps.slice(-limit) })
  } catch (err) {
    console.error('[GET /api/net-worth-history]', err)
    return NextResponse.json({
      success: true,
      data: [],
      warning: 'Riwayat net worth sementara tidak tersedia',
    })
  }
}

// POST /api/net-worth-history — save a snapshot
export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { value } = await request.json()
    if (typeof value !== 'number') return NextResponse.json({ success: false, error: 'value required' }, { status: 400 })

    const db  = getAdminDatabase()
    const now = new Date().toISOString()

    // Append-only, one snapshot per WIB calendar day. The day's value is
    // updated in place (so intraday edits don't create thousands of points)
    // but createdAt is the FIRST time we saw the day — history never moves.
    const dayKey = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
    const dayRef = db.ref(`users/${userId}/netWorthHistory/day_${dayKey}`)
    const existing = await dayRef.get()
    if (existing.exists()) {
      const prev = existing.val() as NetWorthSnapshot
      await dayRef.update({ value, updatedAt: now })
      return NextResponse.json({ success: true, data: { ...prev, value, updatedAt: now } })
    }

    const snapshot: NetWorthSnapshot = { id: `day_${dayKey}`, userId, value, createdAt: now }
    await dayRef.set(snapshot)
    return NextResponse.json({ success: true, data: snapshot }, { status: 201 })
  } catch (err) {
    console.error('[POST /api/net-worth-history]', err)
    return NextResponse.json({
      success: true,
      data: null,
      warning: 'Snapshot net worth tidak tersimpan sementara',
    })
  }
}
