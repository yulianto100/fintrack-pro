import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import type { Loan, LoanPayment, Transaction, WalletAccount, WalletType } from '@/types'
import { todayDateKey } from '@/lib/date-key'
import { safeNum, isValidDateKey } from '@/lib/utils'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

function todayIso() {
  return todayDateKey()
}

function getStatus(remainingAmount: number, dueDate?: string): Loan['status'] {
  if (remainingAmount <= 0) return 'paid'
  if (dueDate && dueDate < todayIso()) return 'overdue'
  return 'active'
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const snap = await db.ref(`users/${userId}/loanPayments/${(await params).id}`).get()
    const payments: LoanPayment[] = snap.exists()
      ? Object.entries(snap.val() as Record<string, LoanPayment>)
        .map(([id, p]) => ({ ...p, id: p.id || id }))
        .sort((a, b) => new Date(b.paymentDate || b.createdAt).getTime() - new Date(a.paymentDate || a.createdAt).getTime())
      : []
    return NextResponse.json({ success: true, data: payments })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = await request.json()
    const amount = Number(body.amount || 0)
    const paymentDate = body.paymentDate || todayIso()
    const wallet = body.wallet || 'cash'
    const walletAccountId = body.walletAccountId || ''
    if (body.walletAccountId != null && body.walletAccountId !== '' && !isDatabaseKey(body.walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })
    const requestId = body.requestId

    // Idempotency: one requestId per payment intent — a timeout retry with
    // the same id must not record (and credit) the payment twice.
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)))
      return NextResponse.json({ success: false, error: 'Request pembayaran tidak valid' }, { status: 400 })

    if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ success: false, error: 'Nominal pembayaran tidak valid' }, { status: 400 })
    if (!isValidDateKey(paymentDate)) return NextResponse.json({ success: false, error: 'Tanggal pembayaran tidak valid' }, { status: 400 })
    if (!['cash', 'bank', 'ewallet'].includes(wallet)) return NextResponse.json({ success: false, error: 'Wallet tidak valid' }, { status: 400 })

    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
    const payHash = requestId
      ? createHash('sha256').update(`${userId}\0${(await params).id}\0${requestId}`).digest('hex').slice(0, 40)
      : null
    if (payHash) {
      const prior = await db.ref(`users/${userId}/loanPayments/${(await params).id}/${payHash}`).get()
      if (prior.exists()) return NextResponse.json({ success: true, data: prior.val() })
    }
    const loanSnap = await db.ref(`users/${userId}/loans/${(await params).id}`).get()
    if (!loanSnap.exists()) return NextResponse.json({ success: false, error: 'Piutang tidak ditemukan' }, { status: 404 })

    const loan = loanSnap.val() as Loan
    if (loan.status === 'written_off') return NextResponse.json({ success: false, error: 'Piutang sudah dihapuskan' }, { status: 400 })
    const remaining = safeNum(loan.remainingAmount)
    if (remaining <= 0) return NextResponse.json({ success: false, error: 'Piutang sudah lunas' }, { status: 400 })
    if (amount > remaining) return NextResponse.json({ success: false, error: `Maksimal pembayaran Rp ${remaining.toLocaleString('id-ID')}` }, { status: 400 })

    // The destination account's type is the source of truth for `wallet` —
    // the UI sends only walletAccountId, so the 'cash' default rejected every
    // bank/e-wallet repayment with 'Tipe akun tujuan tidak sesuai'.
    let walletAccount: WalletAccount | null = null
    let resolvedWallet: WalletType = wallet as WalletType
    if (walletAccountId) {
      const accSnap = await db.ref(`users/${userId}/walletAccounts/${walletAccountId}`).get()
      if (!accSnap.exists()) return NextResponse.json({ success: false, error: 'Akun tujuan tidak ditemukan' }, { status: 400 })
      walletAccount = accSnap.val() as WalletAccount
      resolvedWallet = walletAccount.type
    }

    const now = new Date().toISOString()

    const paymentRef = payHash
      ? { key: payHash }
      : db.ref(`users/${userId}/loanPayments/${(await params).id}`).push()
    const txRef = payHash
      ? { key: `${payHash}_tx` }
      : db.ref(`users/${userId}/transactions`).push()
    const paidAmount = safeNum(loan.paidAmount) + amount
    const remainingAmount = Math.max(0, safeNum(loan.principalAmount) - paidAmount)

    const payment: LoanPayment = {
      id: paymentRef.key!,
      userId,
      loanId: (await params).id,
      amount,
      paymentDate,
      wallet: resolvedWallet,
      ...(walletAccountId && { walletAccountId }),
      ...(walletAccount?.name && { walletAccountName: walletAccount.name }),
      ...(body.note && { note: String(body.note) }),
      transactionId: txRef.key!,
      createdAt: now,
    }

    const tx: Transaction = {
      id: txRef.key!,
      userId,
      type: 'loan_repayment',
      amount,
      categoryId: 'loan_repayment',
      categoryName: 'Bayar Piutang',
      categoryIcon: '💸',
      description: `${loan.personName} bayar piutang`,
      date: paymentDate,
      wallet: resolvedWallet,
      ...(walletAccountId && { walletAccountId }),
      loanId: (await params).id,
      loanPersonName: loan.personName,
      tags: ['loan', 'piutang', 'repayment'],
      createdAt: now,
      updatedAt: now,
    }

    const updates: Record<string, unknown> = {
      [`users/${userId}/loanPayments/${(await params).id}/${paymentRef.key}`]: payment,
      [`users/${userId}/transactions/${txRef.key}`]: tx,
      [`users/${userId}/loans/${(await params).id}/paidAmount`]: paidAmount,
      [`users/${userId}/loans/${(await params).id}/remainingAmount`]: remainingAmount,
      [`users/${userId}/loans/${(await params).id}/status`]: getStatus(remainingAmount, loan.dueDate),
      [`users/${userId}/loans/${(await params).id}/updatedAt`]: now,
    }
    await db.ref().update(updates)
    return NextResponse.json({ success: true, data: payment })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[POST /api/loans/id/payments]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
