import { isExpenseForWalletBalance, isIncomeForWalletBalance } from './transaction-rules'
import { safeNum } from './safe-num'
import type { getAdminDatabase } from './firebase-admin'
import type { Transaction, WalletType } from '../types'

export function calculateWalletTotals(
  transactions: Transaction[], accounts: Array<{ type: 'bank' | 'ewallet'; balance: number }>,
): Record<WalletType, number> {
  const totals = {
    cash: calculateWalletBalance(transactions, 'cash'),
    bank: calculateWalletBalance(transactions, 'bank'),
    ewallet: calculateWalletBalance(transactions, 'ewallet'),
  }
  for (const account of accounts) totals[account.type] += safeNum(account.balance)
  return totals
}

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
    if (isIncomeForWalletBalance(tx) && fromAccount) balance += safeNum(tx.amount)
    if (isExpenseForWalletBalance(tx) && fromAccount) balance -= safeNum(tx.amount)
    if (tx.type === 'transfer') {
      if (fromAccount) balance -= safeNum(tx.amount)
      if (toAccount) balance += safeNum(tx.amount)
    }
  }
  return balance
}

// Balance available when EDITING an existing transaction: the edited row is
// replaced by the new version, so it must be excluded from the ledger before
// the new amount is validated (otherwise the old amount inflates the result).
export function availableBalanceForEdit(
  transactions: Transaction[],
  editedId: string,
  wallet: WalletType,
  accountId?: string,
  openingBalance = 0,
): number {
  return calculateWalletBalance(
    transactions.filter((tx) => tx.id !== editedId),
    wallet,
    accountId,
    openingBalance,
  )
}

export function inferOpeningBalance(
  transactions: Transaction[],
  wallet: WalletType,
  accountId: string,
  account: { balance?: number; openingBalance?: number },
): number {
  if (Number.isFinite(account.openingBalance)) return Number(account.openingBalance)
  const delta = calculateWalletBalance(transactions, wallet, accountId)
  return safeNum(account.balance) - delta
}

export async function ensureOpeningBalance(
  db: ReturnType<typeof getAdminDatabase>,
  userId: string,
  wallet: WalletType,
  accountId: string,
): Promise<number> {
  const userRef = db.ref(`users/${userId}`)
  const result = await userRef.transaction((current) => {
    // Firebase invokes this callback once with null (optimistic estimate) before
    // it reads the server value. Returning undefined on that pass aborts the
    // transaction outright, so treat the null pass as "no change yet".
    if (current === null) return current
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