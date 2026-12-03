import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import { advanceDateKey, todayDateKey } from '@/lib/date-key'
import type { Bill, Transaction, WalletType } from '@/types'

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

function walletField(value: unknown): WalletType | null {
  return value === 'cash' || value === 'bank' || value === 'ewallet' ? value : null
}


export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = asRecord(await request.json().catch(() => ({})))
    if (body.walletAccountId != null && body.walletAccountId !== '' && !isDatabaseKey(body.walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })
    const wallet = walletField(body.wallet)
    if (!wallet)
      return NextResponse.json({ success: false, error: 'Wallet tidak valid' }, { status: 400 })
    const walletAccountId = typeof body.walletAccountId === 'string' && body.walletAccountId
      ? body.walletAccountId
      : undefined

    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(
      db,
      userId,
      ['ledger'],
    )
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Pembayaran sedang diproses' }, { status: 409 })

    try {
      const openingBalance = walletAccountId
        ? await ensureOpeningBalance(db, userId, wallet, walletAccountId)
        : 0
      const billRef = db.ref(`users/${userId}/bills/${(await params).id}`)
      const [billSnap, txSnap, accountSnap] = await Promise.all([
        billRef.get(),
        db.ref(`users/${userId}/transactions`).get(),
        walletAccountId
          ? db.ref(`users/${userId}/walletAccounts/${walletAccountId}`).get()
          : Promise.resolve(null),
      ])
      if (!billSnap.exists()) return NextResponse.json({ success: false, error: 'Tagihan tidak ditemukan' }, { status: 404 })

      const bill = billSnap.val() as Bill
      if (bill.isPaid) return NextResponse.json({ success: false, error: 'Sudah dibayar' }, { status: 400 })
      if (walletAccountId && (!accountSnap?.exists() || accountSnap.val()?.type !== wallet))
        return NextResponse.json({ success: false, error: 'Akun sumber tidak valid' }, { status: 400 })
      const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
      const currentBalance = calculateWalletBalance(transactions, wallet, walletAccountId, openingBalance)
      if (!Number.isFinite(bill.amount) || bill.amount <= 0)
        return NextResponse.json({ success: false, error: 'Jumlah tagihan tidak valid' }, { status: 400 })
      if (currentBalance < bill.amount)
        return NextResponse.json({ success: false, error: 'Saldo tidak cukup', currentBalance }, { status: 400 })

    const txRef = db.ref(`users/${userId}/transactions`).push()
    const now = new Date().toISOString()
    const today = todayDateKey()
    const tx: Transaction = {
      id: txRef.key!,
      userId,
      type: 'expense',
      amount: bill.amount,
      categoryId: bill.categoryId || '',
      description: bill.name,
      date: today,
      wallet,
      createdAt: now,
      updatedAt: now,
      tags: ['bill', `bill_${(await params).id}`],
    }
    if (bill.categoryName) tx.categoryName = bill.categoryName
    if (bill.categoryIcon) tx.categoryIcon = bill.categoryIcon
    if (walletAccountId) tx.walletAccountId = walletAccountId

      const updates: Record<string, unknown> = {
        [`users/${userId}/transactions/${txRef.key}`]: tx,
        [`users/${userId}/bills/${(await params).id}/isPaid`]: true,
        [`users/${userId}/bills/${(await params).id}/paidDate`]: today,
        [`users/${userId}/bills/${(await params).id}/paidTransactionId`]: txRef.key,
        [`users/${userId}/bills/${(await params).id}/updatedAt`]: now,
      }
      if (bill.recurring === 'monthly' || bill.recurring === 'yearly') {
        // A malformed dueDate must not block the payment itself — skip the
        // next occurrence instead of failing the whole request with a 500.
        try {
          const nextRef = db.ref(`users/${userId}/bills`).push()
          const nextBill: Bill = {
            ...bill,
            id: nextRef.key!,
            dueDate: advanceDateKey(bill.dueDate, bill.recurring),
            isPaid: false,
            createdAt: now,
            updatedAt: now,
          }
          delete nextBill.paidDate
          delete nextBill.paidTransactionId
          updates[`users/${userId}/bills/${nextRef.key}`] = nextBill
        } catch (nextErr) {
          console.warn('[POST /api/bills/[id]/pay] skip next occurrence:', nextErr)
        }
      }
      await db.ref().update(updates)

      return NextResponse.json({ success: true, data: { transaction: tx } })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[POST /api/bills/[id]/pay]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
