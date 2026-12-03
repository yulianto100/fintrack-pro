import type { Transaction, TransactionFilters } from '@/types'

export function matchesTransactionFilters(tx: Transaction, filters: TransactionFilters): boolean {
  const date = (tx.date || '').split('T')[0]
  if (filters.dateFrom && date < filters.dateFrom) return false
  if (filters.dateTo && date > filters.dateTo) return false
  if (filters.minAmount !== undefined && tx.amount < filters.minAmount) return false
  if (filters.maxAmount !== undefined && tx.amount > filters.maxAmount) return false
  if (filters.walletAccountId && tx.walletAccountId !== filters.walletAccountId && tx.toWalletAccountId !== filters.walletAccountId) return false
  const hasAttachment = !!(tx.attachmentType || tx.attachmentPath || tx.attachmentUrl)
  if (filters.attachment === 'yes' && !hasAttachment) return false
  if (filters.attachment === 'no' && hasAttachment) return false
  return true
}
