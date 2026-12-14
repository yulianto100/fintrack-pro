import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { validateCurrencyHoldingInput } from '@/lib/fx'
import type { CurrencyHolding } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

function sortHoldings(rows: CurrencyHolding[]): CurrencyHolding[] {
  return rows.sort((a, b) => {
    const byCurrency = a.currency.localeCompare(b.currency)
    if (byCurrency !== 0) return byCurrency
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  })
}

export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const snap = await getAdminDatabase().ref(`users/${userId}/portfolio/currencies`).get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })
    return NextResponse.json({ success: true, data: sortHoldings(Object.values(snap.val()) as CurrencyHolding[]) })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return NextResponse.json({ success: false, error: 'Data valas tidak valid' }, { status: 400 })
    const parsed = validateCurrencyHoldingInput(body)
    if (!parsed.ok) return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })

    const db = getAdminDatabase()
    const ref = db.ref(`users/${userId}/portfolio/currencies`)

    // Replay-safe: retrying the same intent returns the stored holding instead
    // of creating a duplicate. Manual holdings have no ledger side effects.
    const requestId = typeof body.requestId === 'string' && body.requestId.length <= 200
      ? body.requestId
      : null
    const holdingKey = requestId
      ? `cur_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (holdingKey) {
      const prior = await ref.child(holdingKey).get()
      if (prior.exists()) return NextResponse.json({ success: true, data: prior.val() }, { status: 201 })
    }

    const newRef = holdingKey ? ref.child(holdingKey) : ref.push()
    const now = new Date().toISOString()
    const holding: CurrencyHolding = {
      id: newRef.key!,
      userId,
      ...parsed.value,
      createdAt: now,
      updatedAt: now,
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
    const body = await request.json().catch(() => null) as Record<string, unknown> | null
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return NextResponse.json({ success: false, error: 'Data valas tidak valid' }, { status: 400 })
    const id = typeof body.id === 'string' ? body.id : ''
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

    const db = getAdminDatabase()
    const ref = db.ref(`users/${userId}/portfolio/currencies/${id}`)
    const snap = await ref.get()
    if (!snap.exists()) return NextResponse.json({ success: false, error: 'Valas tidak ditemukan' }, { status: 404 })

    const current = snap.val() as CurrencyHolding
    const merged = {
      currency: body.currency ?? current.currency,
      amount: body.amount ?? current.amount,
      avgRate: body.avgRate ?? current.avgRate,
      buyDate: body.buyDate ?? current.buyDate ?? '',
      notes: body.notes ?? current.notes ?? '',
    }
    const parsed = validateCurrencyHoldingInput(merged)
    if (!parsed.ok) return NextResponse.json({ success: false, error: parsed.error }, { status: 400 })

    await ref.update({ ...parsed.value, updatedAt: new Date().toISOString() })
    return NextResponse.json({ success: true, data: { ...current, ...parsed.value } })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const id = new URL(request.url).searchParams.get('id')
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    const db = getAdminDatabase()
    const ref = db.ref(`users/${userId}/portfolio/currencies/${id}`)
    if (!(await ref.get()).exists())
      return NextResponse.json({ success: false, error: 'Valas tidak ditemukan' }, { status: 404 })
    await ref.remove()
    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
