/**
 * lib/recurring-guard.ts
 * Finds recurring transactions that are due, overdue, or coming up.
 * Pure functions; UI in components/dashboard/RecurringDueGuard.tsx
 */
import type { RecurringTransaction } from '@/types'
import { todayDateKey, shiftDateKey } from '@/lib/date-key'

export interface RecurringDue {
  id: string
  description: string
  amount: number
  type: 'income' | 'expense'
  categoryId: string
  categoryName?: string
  categoryIcon?: string
  wallet: string
  frequency: string
  nextRunDate: string
  status: 'overdue' | 'due' | 'upcoming'
  daysLabel: string
}

export function getRecurringDue(items: RecurringTransaction[], now: Date = new Date()): RecurringDue[] {
  if (!items.length) return []

  const today = todayDateKey(now.getTime())
  const tomorrowStr = shiftDateKey(1, now.getTime())
  const threeDaysStr = shiftDateKey(3, now.getTime())

  return items
    .filter((item) => item.isActive && item.nextRunDate <= threeDaysStr)
    .sort((a, b) => a.nextRunDate.localeCompare(b.nextRunDate))
    .map((item) => {
      const next = item.nextRunDate
      let status: 'overdue' | 'due' | 'upcoming'
      let daysLabel: string

      if (next < today) {
        status = 'overdue'
        const diff = Math.round((now.getTime() - new Date(next).getTime()) / 86400000)
        daysLabel = diff === 0 ? 'Hari ini' : diff === 1 ? 'Kemarin' : `${diff} hari lewat`
      } else if (next === today || next === tomorrowStr) {
        status = 'due'
        daysLabel = next === today ? 'Hari ini' : 'Besok'
      } else {
        status = 'upcoming'
        daysLabel = `${Math.round((new Date(next).getTime() - now.getTime()) / 86400000)} hari lagi`
      }

      return {
        id: item.id,
        description: item.description,
        amount: item.amount,
        type: item.type,
        categoryId: item.categoryId,
        categoryName: item.categoryName,
        categoryIcon: item.categoryIcon,
        wallet: item.wallet,
        frequency: item.frequency,
        nextRunDate: next,
        status,
        daysLabel,
      }
    })
}