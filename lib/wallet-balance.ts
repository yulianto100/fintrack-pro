import { isExpenseForWalletBalance, isIncomeForWalletBalance } from './transaction-rules'
import type { getAdminDatabase } from './firebase-admin'
import type { Transaction, WalletType } from '../types'

export function calculateWalletBalance(
  transactions: Transaction[],
  wallet: WalletType,
  accountId?: string,
  openingBalance = 0,
): number {
  let balance = openingBalance
  for (const tx of transactions) {
    const fromAccount = accountId
      ? tx.walletAccountId === accountId
      : tx.wallet === wallet && !tx.walletAccountId
    const toAccount = accountId
      ? tx.toWalletAccountId === accountId
      : tx.toWallet === wallet && !tx.toWalletAccountId
    if (isIncomeForWalletBalance(tx) && fromAccount) balance += Number(tx.amount || 0)
    if (isExpenseForWalletBalance(tx) && fromAccount) balance -= Number(tx.amount || 0)
    if (tx.type === 'transfer') {
      if (fromAccount) balance -= Number(tx.amount || 0)
      if (toAccount) balance += Number(tx.amount || 0)
    }
  }
  return balance
}

export function inferOpeningBalance(
  transactions: Transaction[],
  wallet: WalletType,
  accountId: string,
  account: { balance?: number; openingBalance?: number },
): number {
  if (Number.isFinite(account.openingBalance)) return Number(account.openingBalance)
  const delta = calculateWalletBalance(transactions, wallet, accountId)
  return Number(account.balance || 0) - delta
}

export async function ensureOpeningBalance(
  db: ReturnType<typeof getAdminDatabase>,
  userId: string,
  wallet: WalletType,
  accountId: string,
): Promise<number> {
  const userRef = db.ref(`users/${userId}`)
  const result = await userRef.transaction((current) => {
    const account = current?.walletAccounts?.[accountId]
    if (!account || account.type !== wallet) return undefined
    if (Number.isFinite(account.openingBalance)) return current
    const transactions: Transaction[] = Object.values(current.transactions || {})
    const openingBalance = inferOpeningBalance(transactions, wallet, accountId, account)
    return {
      ...current,
      walletAccounts: {
        ...current.walletAccounts,
        [accountId]: { ...account, openingBalance },
      },
    }
  })
  if (!result.committed) throw new Error('Akun wallet tidak valid')
  return Number(result.snapshot.child(`walletAccounts/${accountId}/openingBalance`).val() || 0)
}