import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import type { ReksadanaHolding, Transaction } from '@/types'
import { todayDateKey } from '@/lib/date-key'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const snap = await getAdminDatabase().ref(`users/${userId}/portfolio/reksadana`).get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })
    return NextResponse.json({ success: true, data: Object.values(snap.val()) })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const { productName, manager, type, unit, buyNAV, currentNAV, buyDate, notes, requestId } = body
    if (!productName || !unit || !buyNAV || !currentNAV)
      return NextResponse.json({ success: false, error: 'productName, unit, buyNAV, currentNAV wajib diisi' }, { status: 400 })
    // NaN guard — non-numeric strings pass the truthiness check above.
    const parsedUnit       = parseFloat(unit)
    const parsedBuyNAV     = parseFloat(buyNAV)
    const parsedCurrentNAV = parseFloat(currentNAV)
    if (!Number.isFinite(parsedUnit)       || parsedUnit       <= 0 ||
        !Number.isFinite(parsedBuyNAV)     || parsedBuyNAV     <= 0 ||
        !Number.isFinite(parsedCurrentNAV) || parsedCurrentNAV <= 0)
      return NextResponse.json({ success: false, error: 'Unit & NAV harus angka lebih dari 0' }, { status: 400 })

    const db     = getAdminDatabase()
    const rkRef = db.ref(`users/${userId}/portfolio/reksadana`)
    // Replay-safe: a retry of the same intent (requestId) returns the stored holding.
    const holdingKey = requestId
      ? `rks_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (holdingKey) {
      const priorSnap = await rkRef.child(holdingKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: priorSnap.val() }, { status: 201 })
    }
    const newRef = holdingKey ? rkRef.child(holdingKey) : rkRef.push()
    const holding: ReksadanaHolding = {
      id: newRef.key!, userId,
      productName,
      manager:    manager    || '',
      type:       type       || 'pasar_uang',
      unit:       parsedUnit,
      buyNAV:     parsedBuyNAV,
      currentNAV: parsedCurrentNAV,
      buyDate:    buyDate    || todayDateKey(),
      notes:      notes      || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    await newRef.set(holding)
    return NextResponse.json({ success: true, data: holding }, { status: 201 })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json() as Record<string, unknown>
    const id = typeof body.id === 'string' ? body.id : ''
    if (!id) return NextResponse.json({ success: false, error: 'id wajib diisi' }, { status: 400 })

    // Whitelist mutable fields — unknown keys are dropped, numerics validated.
    const updates: Record<string, unknown> = {}
    for (const key of ['productName', 'manager', 'type', 'buyDate', 'notes'] as const) {
      if (typeof body[key] === 'string') updates[key] = body[key]
    }
    for (const key of ['unit', 'buyNAV', 'currentNAV'] as const) {
      if (body[key] !== undefined) {
        const num = Number(body[key])
        if (!Number.isFinite(num) || num <= 0)
          return NextResponse.json({ success: false, error: 'Nilai tidak valid' }, { status: 400 })
        updates[key] = num
      }
    }

    await getAdminDatabase().ref(`users/${userId}/portfolio/reksadana/${id}`).update({ ...updates, updatedAt: new Date().toISOString() })
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const url = new URL(request.url)
    const id = url.searchParams.get('id')
    if (!id) return NextResponse.json({ success: false, error: 'id wajib diisi' }, { status: 400 })

    // Cash-out is created HERE, server-side and idempotently (deterministic tx
    // key), before the holding is removed. The browser only sends DELETE, so a
    // failed tx can never delete the holding without paying out — or pay out
    // twice on a retry.
    const db = getAdminDatabase()
    const holdRef = db.ref(`users/${userId}/portfolio/reksadana/${id}`)
    const snap = await holdRef.get()
    if (!snap.exists()) return NextResponse.json({ success: true, alreadyGone: true })

    const h = snap.val() as ReksadanaHolding
    // NAV preference: the client may pass the NAV it displayed (validated);
    // otherwise fall back to the stored currentNAV. Never trust blindly.
    const rawNav = Number(url.searchParams.get('nav'))
    const storedNav = Number(h.currentNAV)
    const nav = Number.isFinite(rawNav) && rawNav > 0 ? rawNav : storedNav
    const payout = Number.isFinite(nav) && nav > 0 ? Math.round(h.unit * nav) : 0

    const txKey = `reksadana_cashout_${id}`
    const updates: Record<string, unknown> = {}
    if (payout > 0) {
      const txRef = db.ref(`users/${userId}/transactions/${txKey}`)
      const txSnap = await txRef.get()
      if (!txSnap.exists()) {
        const now = new Date().toISOString()
        const tx: Transaction = {
          id: txKey,
          userId,
          type: 'income',
          amount: payout,
          categoryId: 'reksadana_cashout',
          categoryName: 'Investasi',
          categoryIcon: '📈',
          description: `Pencairan reksadana: ${h.productName}`,
          date: now.slice(0, 10),
          wallet: 'bank',
          tags: ['reksadana_cashout'],
          createdAt: now,
          updatedAt: now,
        }
        updates[`users/${userId}/transactions/${txKey}`] = tx
      }
    }
    await db.ref().update(updates)
    await holdRef.remove()
    return NextResponse.json({ success: true, payout })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
