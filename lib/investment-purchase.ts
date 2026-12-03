import { createHash } from 'node:crypto'
import { getAdminDatabase } from './firebase-admin'
import { acquireFinancialLocks } from './financial-lock'
import { calculateWalletBalance, inferOpeningBalance } from './wallet-balance'
import { todayDateKey } from './date-key'
import type { Transaction, WalletType } from '@/types'

export async function purchaseInvestment(
  db: ReturnType<typeof getAdminDatabase>, userId: string, scope: string,
  holding: { id: string }, cost: number, funding: unknown, requestId: unknown,
) {
  const source = funding as { wallet?: WalletType; walletAccountId?: string } | null
  if (!source || !['cash', 'bank', 'ewallet'].includes(source.wallet || '') ||
      typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId) ||
      !Number.isFinite(cost) || cost <= 0 ||
      (source.walletAccountId !== undefined && (typeof source.walletAccountId !== 'string' || /[.#$\[\]/]/.test(source.walletAccountId)))) {
    return { status: 400, body: { success: false, error: 'Sumber dana atau request investasi tidak valid' } }
  }
  const release = await acquireFinancialLocks(db, userId, ['ledger'])
  if (!release) return { status: 409, body: { success: false, error: 'Investasi sedang diproses' } }
  try {
    const key = createHash('sha256').update(`${scope}\0${requestId}`).digest('hex').slice(0, 40)
    const receiptPath = `users/${userId}/financialRequests/investment-purchases/${key}`
    const receipt = await db.ref(receiptPath).get()
    if (receipt.exists()) return { status: 201, body: { success: true, data: receipt.val(), replayed: true } }
    const wallet = source.wallet!
    const accountId = source.walletAccountId || undefined
    const txSnap = await db.ref(`users/${userId}/transactions`).get()
    const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
    let opening = 0
    if (accountId) {
      const acc = await db.ref(`users/${userId}/walletAccounts/${accountId}`).get()
      if (!acc.exists() || acc.val().type !== wallet)
        return { status: 400, body: { success: false, error: 'Akun sumber tidak valid' } }
      opening = inferOpeningBalance(transactions, wallet, accountId, acc.val())
    }
    if (calculateWalletBalance(transactions, wallet, accountId, opening) < cost)
      return { status: 400, body: { success: false, error: 'Saldo tidak cukup untuk investasi ini' } }
    const txId = `investment_purchase_${key}`
    const now = new Date().toISOString()
    const tx: Transaction = {
      id: txId, userId, type: 'expense', amount: cost, wallet,
      ...(accountId && { walletAccountId: accountId }),
      categoryId: 'investment_purchase', categoryName: 'Investasi', categoryIcon: '📈',
      description: `Catat pembelian ${scope}`, date: todayDateKey(), tags: ['investasi'],
      createdAt: now, updatedAt: now,
    }
    const updates: Record<string, unknown> = {
      [`users/${userId}/portfolio/${scope}/${holding.id}`]: holding,
      [`users/${userId}/transactions/${txId}`]: tx,
      [receiptPath]: holding,
    }
    if (accountId) updates[`users/${userId}/walletAccounts/${accountId}/openingBalance`] = opening
    await db.ref().update(updates)
    return { status: 201, body: { success: true, data: holding } }
  } finally { await release().catch(() => {}) }
}
