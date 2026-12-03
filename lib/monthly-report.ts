import type { Transaction } from '@/types'
import { isExpenseForSummary, hasCreditCardPaymentMarker } from './transaction-rules'

export function getMonthlyReport(transactions: Transaction[], month: string) {
  const [year, number] = month.split('-').map(Number)
  const previousMonth = number === 1 ? `${year - 1}-12` : `${year}-${String(number - 1).padStart(2, '0')}`
  let income = 0, expense = 0, previousExpense = 0
  const categories = new Map<string, { name: string; amount: number }>()
  for (const tx of transactions) {
    if (!Number.isFinite(tx.amount) || tx.amount <= 0 || hasCreditCardPaymentMarker(tx)) continue
    if (tx.date?.startsWith(previousMonth) && isExpenseForSummary(tx)) previousExpense += tx.amount
    if (!tx.date?.startsWith(month)) continue
    if (tx.type === 'income') income += tx.amount
    if (!isExpenseForSummary(tx)) continue
    expense += tx.amount
    const key = tx.categoryId || 'uncategorized'
    const category = categories.get(key) || { name: tx.categoryName || 'Tanpa kategori', amount: 0 }
    category.amount += tx.amount
    categories.set(key, category)
  }
  const topCategory = [...categories.values()].sort((a, b) => b.amount - a.amount)[0]
  const expenseChange = previousExpense > 0 ? (expense - previousExpense) / previousExpense * 100 : null
  return { income, expense, balance: income - expense, previousMonth, previousExpense, expenseChange, topCategory }
}
