import type { Transaction } from '@/types'
import { isCreditCardPurchase, isDomainTransaction, hasCreditCardPaymentMarker } from './transaction-rules'

const normalizedDescription = (value?: string) => (value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

export function findDuplicateTransaction(
  transactions: Transaction[], draft: Partial<Transaction>, excludedId?: string,
): Transaction | undefined {
  const description = normalizedDescription(draft.description)
  if (!description || !Number.isFinite(draft.amount) || Number(draft.amount) <= 0 ||
      !draft.date || (draft.type !== 'income' && draft.type !== 'expense')) return undefined
  const isCard = draft.type === 'expense' && draft.paymentMethod === 'credit_card'
  return transactions.find(tx => {
    if (tx.id === excludedId || tx.isExternalTransfer || isDomainTransaction(tx) || hasCreditCardPaymentMarker(tx)) return false
    if ((isCreditCardPurchase(tx) ? 'expense' : tx.type) !== draft.type ||
        tx.amount !== draft.amount || tx.date?.split('T')[0] !== draft.date?.split('T')[0] ||
        normalizedDescription(tx.description) !== description || isCreditCardPurchase(tx) !== isCard) return false
    return isCard
      ? !!draft.creditCardId && tx.creditCardId === draft.creditCardId
      : tx.wallet === draft.wallet && (tx.walletAccountId || '') === (draft.walletAccountId || '')
  })
}
