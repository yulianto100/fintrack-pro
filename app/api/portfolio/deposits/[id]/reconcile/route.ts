import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { isDatabaseKey } from '@/lib/firebase-key'
import { isDomainTransaction } from '@/lib/transaction-rules'
import type { Deposit, Transaction } from '@/types'

export const runtime = 'nodejs'

// Explicit owner reconciliation only: preserve a receipt before removing an unassigned legacy payout.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  const userId = session?.user?.id
  if (!userId || userId === 'undefined' || userId === 'null')
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  const origin = new URL(process.env.NEXTAUTH_URL || request.url).origin
  if (request.headers.get('origin') !== origin)
    return NextResponse.json({ success: false, error: 'Origin tidak diizinkan' }, { status: 403 })

  try {
    const { id } = await params
    const { transactionId, confirmation } = await request.json()
    if (!isDatabaseKey(id) || !isDatabaseKey(transactionId) || confirmation !== 'HAPUS PENCAIRAN LAMA')
      return NextResponse.json({ success: false, error: 'ID dan konfirmasi rekonsiliasi wajib diisi' }, { status: 400 })
    const db = getAdminDatabase()
    const release = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!release) return NextResponse.json({ success: false, error: 'Ledger sedang diproses' }, { status: 409 })
    try {
      const result = await db.ref(`users/${userId}`).transaction(current => {
        if (current === null) return current
        const holding = current.portfolio?.deposits?.[id] as Deposit | undefined
        const tx = current.transactions?.[transactionId] as Transaction | undefined
        const previous = current.financialRequests?.['payout-reviews']?.deposits?.[id]
        if (!tx && previous?.status === 'reconciled_removed' && previous.removedTransaction?.id === transactionId &&
            holding?.payoutTransactionId === transactionId && holding.maturedAt) return current
        if (!holding || holding.status !== 'matured' || holding.payoutTransactionId || holding.maturedAt || !tx ||
            tx.id !== transactionId || tx.userId !== userId || tx.type !== 'income' || tx.wallet !== 'bank' ||
            tx.walletAccountId || tx.toWalletAccountId || tx.creditCardId || tx.isExternalTransfer || isDomainTransaction(tx) ||
            tx.attachmentPath || tx.attachmentUrl || tx.attachmentType ||
            tx.description !== `Deposito jatuh tempo: ${holding.bankName}` ||
            tx.date !== holding.maturityDate || !Number.isFinite(tx.amount) || tx.amount <= 0 ||
            tx.amount !== Number(holding.netFinalValue ?? holding.finalValue) ||
            !Number.isFinite(Date.parse(tx.createdAt))) return undefined
        const candidates = Object.values(current.portfolio.deposits) as Deposit[]
        if (candidates.filter(d => d.bankName === holding.bankName && d.maturityDate === tx.date &&
            Number(d.netFinalValue ?? d.finalValue) === tx.amount).length !== 1) return undefined
        const now = new Date().toISOString()
        const transactions = { ...current.transactions }
        delete transactions[transactionId]
        const reviews = current.financialRequests?.['payout-reviews'] || {}
        return {
          ...current,
          transactions,
          portfolio: { ...current.portfolio, deposits: { ...current.portfolio.deposits,
            [id]: { ...holding, payoutTransactionId: transactionId, maturedAt: tx.createdAt, updatedAt: now },
          } },
          financialRequests: { ...current.financialRequests, 'payout-reviews': { ...reviews, deposits: {
            ...reviews.deposits,
            [id]: { ...previous, status: 'reconciled_removed', reason: 'owner_requested_legacy_payout_removal',
              removedTransaction: tx, previousDeposit: holding, reconciledAt: now },
          } } },
        }
      })
      if (!result.committed || result.snapshot.child(`portfolio/deposits/${id}/payoutTransactionId`).val() !== transactionId ||
          result.snapshot.child(`transactions/${transactionId}`).exists())
        return NextResponse.json({ success: false, error: 'Data berubah atau pencairan tidak dapat dicocokkan secara unik' }, { status: 409 })
      return NextResponse.json({ success: true, data: { removedTransactionId: transactionId, replayProtected: true } })
    } finally { await release().catch(() => {}) }
  } catch {
    return NextResponse.json({ success: false, error: 'Rekonsiliasi tidak dapat diselesaikan' }, { status: 500 })
  }
}
