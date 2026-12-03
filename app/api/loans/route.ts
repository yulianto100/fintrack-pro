import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import type { Loan, Transaction, WalletAccount, WalletType } from '@/types'
import { todayDateKey } from '@/lib/date-key'
import { isValidDateKey } from '@/lib/utils'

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

function getLoanStatus(remainingAmount: number, dueDate?: string): Loan['status'] {
  if (remainingAmount <= 0) return 'paid'
  if (dueDate && dueDate < todayIso()) return 'overdue'
  return 'active'
}

async function getWalletAccount(db: ReturnType<typeof getAdminDatabase>, userId: string, walletAccountId?: string) {
  if (!walletAccountId) return null
  const snap = await db.ref(`users/${userId}/walletAccounts/${walletAccountId}`).get()
  if (!snap.exists()) return null
  return snap.val() as WalletAccount
}

export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const db = getAdminDatabase()
    const snap = await db.ref(`users/${userId}/loans`).get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })

    const loans: Loan[] = Object.entries(snap.val() as Record<string, Loan>)
      .map(([id, loan]) => ({
        ...loan,
        id: loan.id || id,
        status: loan.status === 'written_off' ? 'written_off' : getLoanStatus(Number(loan.remainingAmount || 0), loan.dueDate),
      }))
      .sort((a, b) => {
        const activeRank = (l: Loan) => l.status === 'active' || l.status === 'overdue' ? 0 : 1
        return activeRank(a) - activeRank(b) || new Date(b.loanDate || b.createdAt || '').getTime() - new Date(a.loanDate || a.createdAt || '').getTime()
      })

    return NextResponse.json({ success: true, data: loans })
  } catch (err) {
    console.error('[GET /api/loans]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json()
    const personName = String(body.personName || '').trim()
    const principalAmount = Number(body.principalAmount || body.amount || 0)
    const loanDate = body.loanDate || todayIso()
    const wallet = body.wallet || 'cash'
    const walletAccountId = body.walletAccountId || ''
    if (body.walletAccountId != null && body.walletAccountId !== '' && !isDatabaseKey(body.walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })
    const requestId = body.requestId

    // Idempotency: a timeout retry with the same requestId must not record a
    // second loan (and a second wallet outflow).
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)))
      return NextResponse.json({ success: false, error: 'Request tidak valid' }, { status: 400 })

    if (!personName) return NextResponse.json({ success: false, error: 'Nama peminjam wajib diisi' }, { status: 400 })
    if (!Number.isFinite(principalAmount) || principalAmount <= 0) return NextResponse.json({ success: false, error: 'Nominal tidak valid' }, { status: 400 })
    if (!isValidDateKey(loanDate) || (body.dueDate && !isValidDateKey(body.dueDate)))
      return NextResponse.json({ success: false, error: 'Tanggal pinjam atau jatuh tempo tidak valid' }, { status: 400 })
    if (!['cash', 'bank', 'ewallet'].includes(wallet)) return NextResponse.json({ success: false, error: 'Wallet tidak valid' }, { status: 400 })

    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
    const loanHash = requestId
      ? createHash('sha256').update(`${userId}\0loan\0${requestId}`).digest('hex').slice(0, 40)
      : null
    if (loanHash) {
      const prior = await db.ref(`users/${userId}/loans/${loanHash}`).get()
      if (prior.exists()) return NextResponse.json({ success: true, data: prior.val() }, { status: 201 })
    }
    // Resolve the funding account FIRST — its type is the source of truth for
    // `wallet`. The UI sends only walletAccountId (no wallet field), so the
    // old 'cash' default made every bank/e-wallet loan abort with
    // 'Akun wallet tidak valid'.
    const walletAccount = await getWalletAccount(db, userId, walletAccountId)
    if (walletAccountId && !walletAccount) return NextResponse.json({ success: false, error: 'Akun asal tidak ditemukan' }, { status: 400 })
    const resolvedWallet: WalletType = walletAccount?.type || wallet
    const openingBalance = walletAccountId
      ? await ensureOpeningBalance(db, userId, resolvedWallet, walletAccountId)
      : 0
    const txSnap = await db.ref(`users/${userId}/transactions`).get()
    const currentBalance = calculateWalletBalance(
      txSnap.exists() ? Object.values(txSnap.val()) : [],
      resolvedWallet,
      walletAccountId || undefined,
      openingBalance,
    )
    if (currentBalance < principalAmount) {
      return NextResponse.json({
        success: false,
        error: `Saldo tidak cukup. Saldo tersedia: Rp ${currentBalance.toLocaleString('id-ID')}`,
      }, { status: 400 })
    }

    const now = new Date().toISOString()
    const loanRef = loanHash
      ? { key: loanHash }
      : db.ref(`users/${userId}/loans`).push()
    const txRef = loanHash
      ? { key: `${loanHash}_tx` }
      : db.ref(`users/${userId}/transactions`).push()

    const loan: Loan = {
      id: loanRef.key!,
      userId,
      personName,
      principalAmount,
      paidAmount: 0,
      remainingAmount: principalAmount,
      status: getLoanStatus(principalAmount, body.dueDate || undefined),
      loanDate,
      ...(body.dueDate && { dueDate: body.dueDate }),
      ...(body.note && { note: String(body.note) }),
      wallet: resolvedWallet,
      ...(walletAccountId && { walletAccountId }),
      ...(walletAccount?.name && { walletAccountName: walletAccount.name }),
      transactionId: txRef.key!,
      createdAt: now,
      updatedAt: now,
    }

    const tx: Transaction = {
      id: txRef.key!,
      userId,
      type: 'loan_given',
      amount: principalAmount,
      categoryId: 'loan_given',
      categoryName: 'Piutang',
      categoryIcon: '🤝',
      description: `Pinjam ke ${personName}`,
      date: loanDate,
      wallet: resolvedWallet,
      ...(walletAccountId && { walletAccountId }),
      loanId: loanRef.key!,
      loanPersonName: personName,
      tags: ['loan', 'piutang'],
      createdAt: now,
      updatedAt: now,
    }

    const updates: Record<string, unknown> = {
      [`users/${userId}/loans/${loanRef.key}`]: loan,
      [`users/${userId}/transactions/${txRef.key}`]: tx,
    }
    await db.ref().update(updates)
    return NextResponse.json({ success: true, data: loan }, { status: 201 })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[POST /api/loans]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
