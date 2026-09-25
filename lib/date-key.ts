export type PeriodFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly'

/** WIB (UTC+7) date key for "today". Servers run UTC — a raw
 *  `toISOString()` returns YESTERDAY's date before 07:00 WIB, silently
 *  backdating transactions, buy dates and loan payments. Always use this
 *  (or shiftDateKey) for date keys. */
export function todayDateKey(nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600_000).toISOString().slice(0, 10)
}

/** WIB date key shifted by N days (negative = past). */
export function shiftDateKey(days: number, nowMs: number = Date.now()): string {
  return new Date(nowMs + 7 * 3600_000 + days * 86400_000).toISOString().slice(0, 10)
}

export function advanceDateKey(dateKey: string, frequency: PeriodFrequency): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!match) throw new Error('Tanggal tidak valid')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const source = new Date(Date.UTC(year, month - 1, day))
  if (source.getUTCFullYear() !== year || source.getUTCMonth() !== month - 1 || source.getUTCDate() !== day) {
    throw new Error('Tanggal tidak valid')
  }
  if (frequency === 'daily' || frequency === 'weekly') {
    source.setUTCDate(source.getUTCDate() + (frequency === 'daily' ? 1 : 7))
    return source.toISOString().slice(0, 10)
  }
  const offset = frequency === 'monthly' ? 1 : 12
  const targetMonthIndex = month - 1 + offset
  const targetYear = year + Math.floor(targetMonthIndex / 12)
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10)
}