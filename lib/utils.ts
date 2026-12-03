import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { format, parseISO, differenceInDays, addMonths } from 'date-fns'
import { id } from 'date-fns/locale'
import type { Deposit, DepositWithCountdown } from '@/types'

// ---- NUMERIC SAFETY ----
export { safeNum } from './safe-num'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// ---- FORMATTING ----
export function formatCurrency(amount: number, currency = 'IDR'): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount)
}

export function formatNumber(num: number, decimals = 2): string {
  return new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(num)
}

export function formatPercent(num: number): string {
  const sign = num >= 0 ? '+' : ''
  return `${sign}${num.toFixed(2)}%`
}

export function formatDate(dateString: string, fmt = 'dd MMM yyyy'): string {
  try {
    return format(parseISO(dateString), fmt, { locale: id })
  } catch {
    return dateString
  }
}

export function formatMonth(dateString: string): string {
  try {
    return format(parseISO(dateString + '-01'), 'MMMM yyyy', { locale: id })
  } catch {
    return dateString
  }
}

// ---- DEPOSIT CALCULATIONS ----
/** Calendar-safe month offset for YYYY-MM-DD keys (no timezone drift). */
/** True when `value` is a YYYY-MM-DD key that exists on the calendar.
 *  Regex alone lets 2026-02-31 / 2026-13-01 through, and `new Date()` then
 *  silently rolls them to another day. */
export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function addMonthsToDateKey(dateKey: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!m) throw new Error('Tanggal tidak valid')
  const year = Number(m[1]); const month = Number(m[2]); const day = Number(m[3])
  const targetMonthIndex = month - 1 + months
  const targetYear = year + Math.floor(targetMonthIndex / 12)
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10)
}

export function calculateDepositMaturity(
  nominal: number,
  interestRate: number,
  tenorMonths: number,
  startDate: string
): { maturityDate: string; finalValue: number; totalInterest: number } {
  const maturityDate = addMonthsToDateKey(startDate, tenorMonths)
  
  // Simple interest: P × r × t
  // where r = annual rate / 12 per month, t = tenorMonths
  // Apply PPh final 20% (Ps. 4 ayat 2) — consistent with form preview
  const TAX_RATE = 0.20
  const monthlyRate   = interestRate / 100 / 12
  const grossInterest = nominal * monthlyRate * tenorMonths
  const tax           = grossInterest * TAX_RATE
  const totalInterest = grossInterest - tax   // net interest after tax
  const finalValue    = nominal + totalInterest

  return { maturityDate, finalValue, totalInterest }
}

export function enrichDeposit(deposit: Deposit): DepositWithCountdown {
  const today = new Date()
  const maturity = parseISO(deposit.maturityDate)
  const start = parseISO(deposit.startDate)
  
  const daysRemaining = differenceInDays(maturity, today)
  const totalDays = differenceInDays(maturity, start)
  const elapsedDays = differenceInDays(today, start)
  // totalDays can be 0 (same-day maturity) or negative (bad dates) — without
  // this guard percentComplete becomes NaN and every countdown renders blank.
  const percentComplete = totalDays > 0
    ? Math.min(100, Math.max(0, (elapsedDays / totalDays) * 100))
    : 100
  
  // Accrued interest so far
  const dailyRate = deposit.interestRate / 100 / 365
  const daysElapsed = Math.max(0, elapsedDays)
  const accruedInterest = deposit.nominal * dailyRate * daysElapsed
  const currentValue = deposit.nominal + accruedInterest
  
  return {
    ...deposit,
    daysRemaining,
    percentComplete,
    currentValue,
  }
}

// ---- ID GENERATION ----
export function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
}

// ---- MONTH HELPERS ----
export function getCurrentMonth(): string {
  return format(new Date(), 'yyyy-MM')
}

export function getMonthOptions(count = 12): Array<{ value: string; label: string }> {
  const options = []
  for (let i = 0; i < count; i++) {
    const date = new Date()
    date.setDate(1)
    date.setMonth(date.getMonth() - i)
    const value = format(date, 'yyyy-MM')
    const label = format(date, 'MMMM yyyy', { locale: id })
    options.push({ value, label })
  }
  return options
}

// ---- STOCK HELPERS ----
export function parseLotValue(lots: number, pricePerShare: number): number {
  return lots * 100 * pricePerShare
}

export function calcProfitLoss(currentValue: number, costBasis: number) {
  const profitLoss = currentValue - costBasis
  const profitLossPercent = costBasis > 0 ? (profitLoss / costBasis) * 100 : 0
  return { profitLoss, profitLossPercent }
}

// ---- LOCAL STORAGE (client-side caching) ----
export function setCache(key: string, data: unknown, ttlSeconds = 30): void {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(key, JSON.stringify({
      data,
      expiresAt: Date.now() + ttlSeconds * 1000,
    }))
  } catch { /* storage full/disabled — cache is best-effort */ }
}

export function getCache<T>(key: string): T | null {
  if (typeof window === 'undefined') return null
  try {
    const item = localStorage.getItem(key)
    if (!item) return null
    const { data, expiresAt } = JSON.parse(item)
    if (Date.now() > expiresAt) {
      localStorage.removeItem(key)
      return null
    }
    return data as T
  } catch {
    // Corrupted or foreign value under our key — drop it instead of
    // crashing every caller (this used to throw an uncaught SyntaxError).
    try { localStorage.removeItem(key) } catch { /* noop */ }
    return null
  }
}

// ---- COLOR HELPERS ----
export function getProfitColor(value: number): string {
  if (value > 0) return 'text-green-400'
  if (value < 0) return 'text-red-400'
  return 'text-gray-400'
}

export function getStatusColor(status: string): string {
  const colors: Record<string, string> = {
    active: 'text-green-400 bg-green-400/10',
    matured: 'text-yellow-400 bg-yellow-400/10',
    withdrawn: 'text-gray-400 bg-gray-400/10',
  }
  return colors[status] || 'text-gray-400 bg-gray-400/10'
}

// ---- DEBOUNCE ----
export function debounce<T extends (...args: unknown[]) => void>(fn: T, delay: number): T {
  let timer: NodeJS.Timeout
  return ((...args: Parameters<T>) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), delay)
  }) as T
}

// ─────────────────────────────────────────────
// AUTO CAPITALIZATION
// ─────────────────────────────────────────────
/**
 * Capitalizes the first letter of each word.
 * "bakso malang" → "Bakso Malang"
 * "makan di mc'd" → "Makan Di Mc'd"
 */
export function capitalizeWords(text: string): string {
  if (!text) return text
  return text.replace(/\b\w/g, char => char.toUpperCase())
}

/**
 * Capitalize only the first character of the string.
 * "bayar listrik" → "Bayar listrik"
 */
export function capitalizeFirst(text: string): string {
  if (!text) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

