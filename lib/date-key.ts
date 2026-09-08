export type PeriodFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly'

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