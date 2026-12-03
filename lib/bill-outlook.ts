import type { Bill } from '@/types'
import { isValidDateKey } from './utils'

export function getBillOutlook(bills: Bill[], today: string) {
  let overdue = 0, next7 = 0, next30 = 0, invalidCount = 0
  let nearest: Bill | undefined
  for (const bill of bills) {
    if (bill.isPaid) continue
    if (!isValidDateKey(bill.dueDate) || !Number.isFinite(bill.amount) || bill.amount <= 0) {
      invalidCount++; continue
    }
    const days = (Date.parse(`${bill.dueDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000
    if (days < 0) overdue += bill.amount
    else {
      if (!nearest || bill.dueDate < nearest.dueDate) nearest = bill
      if (days <= 7) next7 += bill.amount
      if (days <= 30) next30 += bill.amount
    }
  }
  return { overdue, next7, next30, nearest, invalidCount }
}
