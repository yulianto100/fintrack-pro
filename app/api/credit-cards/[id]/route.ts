import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import type { CreditCard } from '@/types'
import { safeNum } from '@/lib/utils'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    return id && id !== 'undefined' && id !== 'null' ? id : null
  } catch {
    return null
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = await req.json() as Partial<CreditCard>
    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Kartu sedang diproses' }, { status: 409 })

    try {
      const ref = db.ref(`users/${userId}/creditCards/${id}`)
      const snap = await ref.get()
      if (!snap.exists()) return NextResponse.json({ success: false, error: 'Kartu tidak ditemukan' }, { status: 404 })

      const current = snap.val() as CreditCard
      const updates: Partial<CreditCard> = { updatedAt: new Date().toISOString() }
      if (typeof body.name === 'string' && body.name.trim()) updates.name = body.name.trim()
      if (typeof body.bankName === 'string') updates.bankName = body.bankName.trim()
      if (typeof body.last4 === 'string') updates.last4 = body.last4.trim().slice(-4)
      if (typeof body.color === 'string') updates.color = body.color

      if (body.limit !== undefined) {
        const limit = Number(body.limit)
        if (!Number.isFinite(limit) || limit <= 0 || limit < safeNum(current.used)) {
          return NextResponse.json({ success: false, error: 'Limit tidak valid atau lebih kecil dari tagihan' }, { status: 400 })
        }
        updates.limit = limit
      }
      // Direct `used` write — needed by the account-restore flow and manual repair.
      // Without this the PATCH silently ignored { used } and restored cards lost their debt.
      if (body.used !== undefined) {
        const used = Number(body.used)
        if (!Number.isFinite(used) || used < 0) {
          return NextResponse.json({ success: false, error: 'Nilai tagihan terpakai tidak valid' }, { status: 400 })
        }
        updates.used = used
      }
      for (const field of ['billingDate', 'dueDate'] as const) {
        if (body[field] !== undefined) {
          const value = Number(body[field])
          if (!Number.isInteger(value) || value < 1 || value > 31) {
            return NextResponse.json({ success: false, error: 'Tanggal kartu tidak valid' }, { status: 400 })
          }
          updates[field] = value
        }
      }

      await ref.update(updates)
      return NextResponse.json({ success: true, data: { ...current, ...updates, id: id } })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[PATCH /api/credit-cards/[id]]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Kartu sedang diproses' }, { status: 409 })

    try {
      const ref = db.ref(`users/${userId}/creditCards/${id}`)
      const [cardSnap, txSnap] = await Promise.all([
        ref.get(),
        db.ref(`users/${userId}/transactions`).get(),
      ])
      if (!cardSnap.exists()) return NextResponse.json({ success: false, error: 'Kartu tidak ditemukan' }, { status: 404 })

      const linked = txSnap.exists() && Object.values(txSnap.val() as Record<string, { creditCardId?: string }>).some(
        (tx) => tx.creditCardId === id,
      )
      if (linked) return NextResponse.json({ success: false, error: 'Kartu memiliki transaksi terkait' }, { status: 409 })

      await ref.remove()
      return NextResponse.json({ success: true })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[DELETE /api/credit-cards/[id]]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
