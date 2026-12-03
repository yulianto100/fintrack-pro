import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance, inferOpeningBalance } from '@/lib/wallet-balance'
import { recalcLoanAfterEdit, collectLoanTransactionIds } from '@/lib/loan-rules'
import type { Loan, LoanPayment, Transaction, WalletAccount, WalletType } from '@/types'
import { safeNum, isValidDateKey } from '@/lib/utils'
import { todayDateKey } from '@/lib/date-key'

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
    const body = await request.json()
    if ((body.loanDate !== undefined && !isValidDateKey(body.loanDate)) || (body.dueDate && !isValidDateKey(body.dueDate)))
      return NextResponse.json({ success: false, error: 'Tanggal pinjam atau jatuh tempo tidak valid' }, { status: 400 })
    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
      const loanRef = db.ref(`users/${userId}/loans/${(await params).id}`)
      const loanSnap = await loanRef.get()
      if (!loanSnap.exists()) return NextResponse.json({ success: false, error: 'Piutang tidak ditemukan' }, { status: 404 })

      const loan = loanSnap.val() as Loan
      const oldPrincipal = safeNum(loan.principalAmount)
      const paidAmount = safeNum(loan.paidAmount)

      // Whitelisted mutable fields only — a raw spread would let a client
      // rewrite userId, id, or transactionId.
      const personName = body.personName !== undefined ? String(body.personName).trim() : loan.personName
      if (!personName) return NextResponse.json({ success: false, error: 'Nama peminjam wajib diisi' }, { status: 400 })

      let principalAmount = oldPrincipal
      if (body.principalAmount !== undefined) {
        principalAmount = Number(body.principalAmount)
        if (!Number.isFinite(principalAmount) || principalAmount <= 0)
          return NextResponse.json({ success: false, error: 'Nominal tidak valid' }, { status: 400 })
        // Server-side mirror of the UI guard: shrinking the principal below
        // what has already been repaid would leave paidAmount > principalAmount
        // (remaining clamps to 0 but the ledger math goes inconsistent).
        if (principalAmount < paidAmount)
          return NextResponse.json({
            success: false,
            error: `Nominal tidak boleh kurang dari yang sudah dibayar (Rp ${paidAmount.toLocaleString('id-ID')})`,
          }, { status: 400 })
      }

      const loanDate = body.loanDate !== undefined ? String(body.loanDate) : loan.loanDate
      const dueDate = body.dueDate !== undefined ? (body.dueDate ? String(body.dueDate) : '') : (loan.dueDate || '')
      const note = body.note !== undefined ? String(body.note) : (loan.note || '')

      // ── Balance validation when the principal GROWS ──────────────────────
      // Raising the amount lends more money out of the funding wallet; the
      // extra (delta) must be covered by the current balance. Lowering is
      // always safe (it returns money).
      const delta = principalAmount - oldPrincipal
      if (delta > 0) {
        const allTxSnap = await db.ref(`users/${userId}/transactions`).get()
        const allTx: Transaction[] = allTxSnap.exists() ? Object.values(allTxSnap.val() as Record<string, Transaction>) : []
        const wallet = (loan.wallet || 'cash') as WalletType
        const accountId = loan.walletAccountId || undefined
        let opening = 0
        if (accountId) {
          const accSnap = await db.ref(`users/${userId}/walletAccounts/${accountId}`).get()
          if (!accSnap.exists()) return NextResponse.json({ success: false, error: 'Akun wallet tidak valid' }, { status: 400 })
          const account = accSnap.val() as WalletAccount
          opening = Number.isFinite(account.openingBalance)
            ? Number(account.openingBalance)
            : inferOpeningBalance(allTx, wallet, accountId, account)
        }
        const currentBalance = calculateWalletBalance(allTx, wallet, accountId, opening)
        if (currentBalance < delta) {
          return NextResponse.json({
            success: false,
            error: `Saldo tidak cukup untuk menambah pinjaman. Saldo tersedia: Rp ${currentBalance.toLocaleString('id-ID')}`,
            currentBalance,
          }, { status: 400 })
        }
      }

      const recalc = recalcLoanAfterEdit(principalAmount, paidAmount, dueDate || undefined, todayDateKey(), loan.status)
      const now = new Date().toISOString()

      const updates: Record<string, unknown> = {
        [`users/${userId}/loans/${(await params).id}`]: {
          ...loan,
          personName,
          principalAmount,
          paidAmount: recalc.paidAmount,
          remainingAmount: recalc.remainingAmount,
          status: recalc.status,
          loanDate,
          dueDate: dueDate || null,
          note: note || null,
          updatedAt: now,
        },
      }

      // Keep the mirrored ledger transaction in sync (amount/name/date), so
      // wallet balances follow the edited principal.
      if (loan.transactionId) {
        const txRef = db.ref(`users/${userId}/transactions/${loan.transactionId}`)
        const txSnap = await txRef.get()
        if (txSnap.exists()) {
          const tx = txSnap.val() as Transaction
          updates[`users/${userId}/transactions/${loan.transactionId}`] = {
            ...tx,
            amount: principalAmount,
            description: `Pinjam ke ${personName}`,
            date: loanDate,
            loanPersonName: personName,
            updatedAt: now,
          }
        }
      }

      await db.ref().update(updates)
      const updated = await loanRef.get()
      return NextResponse.json({ success: true, data: updated.val() })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[PATCH /api/loans/id]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
      const loanId = (await params).id
      const loanSnap = await db.ref(`users/${userId}/loans/${loanId}`).get()
      if (!loanSnap.exists()) return NextResponse.json({ success: false, error: 'Piutang tidak ditemukan' }, { status: 404 })
      const loan = loanSnap.val() as Loan

      const paymentsSnap = await db.ref(`users/${userId}/loanPayments/${loanId}`).get()
      const txSnap = await db.ref(`users/${userId}/transactions`).get()
      const txIds = collectLoanTransactionIds(
        loan,
        loanId,
        paymentsSnap.exists() ? (paymentsSnap.val() as Record<string, LoanPayment>) : null,
        txSnap.exists() ? (txSnap.val() as Record<string, Transaction>) : null,
      )

      // Removing the disbursement refunds the principal; removing the
      // repayments takes their credits back. Net wallet effect = remaining
      // (the receivable that never really existed is returned).
      const updates: Record<string, unknown> = {
        [`users/${userId}/loans/${loanId}`]: null,
        [`users/${userId}/loanPayments/${loanId}`]: null,
      }
      for (const txId of txIds) updates[`users/${userId}/transactions/${txId}`] = null

      await db.ref().update(updates)
      return NextResponse.json({ success: true, data: { id: loanId, removedTransactions: txIds.length } })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[DELETE /api/loans/id]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
