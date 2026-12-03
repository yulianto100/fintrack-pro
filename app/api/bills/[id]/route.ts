import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import type { BillRecurring } from '@/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type BodyRecord = Record<string, unknown>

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

function asRecord(value: unknown): BodyRecord {
  return typeof value === 'object' && value !== null ? value as BodyRecord : {}
}

function normalizedRecurring(value: unknown): BillRecurring | undefined {
  if (value === 'none' || value === 'monthly' || value === 'yearly') return value
  return undefined
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = asRecord(await request.json())
    const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() }

    if (typeof body.name === 'string') updates.name = body.name.trim()
    if (body.amount !== undefined) {
      const amount = Number(body.amount)
      if (Number.isFinite(amount) && amount > 0) updates.amount = amount
    }
    if (typeof body.dueDate === 'string') {
      const dk = body.dueDate.slice(0, 10)
      const [dy, dm, dd] = dk.split('-').map(Number)
      const dParsed = new Date(dy, dm - 1, dd)
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(dk) &&
        dParsed.getFullYear() === dy && dParsed.getMonth() === dm - 1 && dParsed.getDate() === dd
      if (!valid)
        return NextResponse.json({ success: false, error: 'Tanggal tidak valid' }, { status: 400 })
      updates.dueDate = dk
    }
    if (typeof body.categoryId === 'string') updates.categoryId = body.categoryId
    if (typeof body.categoryName === 'string') updates.categoryName = body.categoryName
    if (typeof body.categoryIcon === 'string') updates.categoryIcon = body.categoryIcon
    if (typeof body.notes === 'string') updates.notes = body.notes
    const recurring = normalizedRecurring(body.recurring)
    if (recurring) updates.recurring = recurring

    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Tagihan sedang diproses' }, { status: 409 })
    try {
      const billRef = db.ref(`users/${userId}/bills/${(await params).id}`)
      const billSnap = await billRef.get()
      if (!billSnap.exists()) return NextResponse.json({ success: false, error: 'Tagihan tidak ditemukan' }, { status: 404 })
      const bill = billSnap.val() as { isPaid?: boolean; amount?: number }
      if (bill.isPaid && updates.amount !== undefined && Number(updates.amount) !== Number(bill.amount))
        return NextResponse.json({ success: false, error: 'Tagihan yang sudah dibayar tidak dapat diubah nominalnya' }, { status: 409 })
      await billRef.update(updates)
      return NextResponse.json({ success: true })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[PATCH /api/bills/[id]]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Tagihan sedang diproses' }, { status: 409 })
    try {
      await db.ref(`users/${userId}/bills/${(await params).id}`).remove()
      return NextResponse.json({ success: true })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[DELETE /api/bills/[id]]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
