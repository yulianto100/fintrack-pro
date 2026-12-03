import type { Transaction } from '../types'

type TransactionLike = Pick<Transaction, 'type'> &
  Partial<Pick<Transaction, 'paymentMethod' | 'tags' | 'categoryId'>>

export function isDomainTransaction(tx: Partial<Transaction>): boolean {
  return Boolean(tx.loanId || tx.type?.startsWith('loan_') || tx.tags?.includes('bill') ||
    tx.tags?.includes('investasi') || tx.tags?.includes('stock_sale') || tx.tags?.includes('gold_sale'))
}

export function isCreditCardPurchase(tx: TransactionLike): boolean {
  return tx.type === 'credit_expense' || (tx.type === 'expense' && tx.paymentMethod === 'credit_card')
}

export function hasCreditCardPaymentMarker(tx: Partial<Transaction>): boolean {
  return tx.categoryId === 'credit_card_payment' || (Array.isArray(tx.tags) && tx.tags.some(
    tag => tag === 'credit_card_payment' || (typeof tag === 'string' && tag.startsWith('cc_')),
  ))
}

export function isCreditCardPayment(tx: TransactionLike): boolean {
  return tx.type === 'transfer' && (
    tx.categoryId === 'credit_card_payment' ||
    tx.tags?.includes('credit_card_payment') === true
  )
}

export function isExpenseForSummary(tx: TransactionLike): boolean {
  if (tx.type === 'credit_expense') return true
  if (tx.type !== 'expense') return false

  return tx.tags?.includes('credit_card_payment') !== true
}

export function isExpenseForWalletBalance(tx: TransactionLike): boolean {
  return (tx.type === 'expense' || tx.type === 'loan_given' || tx.type === 'loan_writeoff') &&
    tx.paymentMethod !== 'credit_card' &&
    tx.tags?.includes('credit_card_payment') !== true
}

export function isIncomeForWalletBalance(tx: TransactionLike): boolean {
  return tx.type === 'income' || tx.type === 'loan_repayment'
}

export function getTransactionMethodLabel(tx: TransactionLike): string | null {
  if (isCreditCardPayment(tx)) return 'Bayar Kartu Kredit'
  if (isCreditCardPurchase(tx)) return 'Kartu Kredit'
  return null
}
