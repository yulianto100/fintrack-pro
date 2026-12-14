import { isValidDateKey } from '@/lib/utils'
import type { CurrencyCode, FxRate } from '@/types'

// ─────────────────────────────────────────────────────────────────────────────
//  Supported currencies
// ─────────────────────────────────────────────────────────────────────────────

export interface FxCurrencyMeta {
  code: CurrencyCode
  name: string
  flag: string
  /** Yahoo Finance symbol that returns IDR per 1 unit of `code`. */
  yahooSymbol: string
}

export const FX_CURRENCIES: readonly FxCurrencyMeta[] = [
  { code: 'USD', name: 'Dolar Amerika', flag: '🇺🇸', yahooSymbol: 'IDR=X' },
  { code: 'SGD', name: 'Dolar Singapura', flag: '🇸🇬', yahooSymbol: 'SGDIDR=X' },
  { code: 'EUR', name: 'Euro', flag: '🇪🇺', yahooSymbol: 'EURIDR=X' },
  { code: 'JPY', name: 'Yen Jepang', flag: '🇯🇵', yahooSymbol: 'JPYIDR=X' },
  { code: 'GBP', name: 'Pound Sterling', flag: '🇬🇧', yahooSymbol: 'GBPIDR=X' },
  { code: 'AUD', name: 'Dolar Australia', flag: '🇦🇺', yahooSymbol: 'AUDIDR=X' },
] as const

export const FX_CURRENCY_CODES: readonly CurrencyCode[] = FX_CURRENCIES.map((c) => c.code)

const FX_BY_CODE = new Map<CurrencyCode, FxCurrencyMeta>(FX_CURRENCIES.map((c) => [c.code, c]))

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === 'string' && FX_BY_CODE.has(value as CurrencyCode)
}

export function fxCurrencyMeta(code: CurrencyCode): FxCurrencyMeta {
  return FX_BY_CODE.get(code)!
}

// ─────────────────────────────────────────────────────────────────────────────
//  Validation
// ─────────────────────────────────────────────────────────────────────────────

export interface CurrencyHoldingInput {
  currency: CurrencyCode
  amount: number
  avgRate: number
  buyDate?: string
  notes?: string
}

export type CurrencyHoldingValidation =
  | { ok: true; value: CurrencyHoldingInput }
  | { ok: false; error: string }

export function validateCurrencyHoldingInput(rawInput: {
  currency?: unknown
  amount?: unknown
  avgRate?: unknown
  buyDate?: unknown
  notes?: unknown
} | null | undefined): CurrencyHoldingValidation {
  if (!rawInput || typeof rawInput !== 'object')
    return { ok: false, error: 'Data valas tidak valid' }
  const input = rawInput

  if (!isCurrencyCode(input.currency))
    return { ok: false, error: 'Mata uang tidak didukung' }

  const amount = typeof input.amount === 'string' ? Number(input.amount.trim()) : Number(input.amount)
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000_000)
    return { ok: false, error: 'Jumlah valas harus angka lebih dari 0' }

  const avgRate = typeof input.avgRate === 'string' ? Number(input.avgRate.trim()) : Number(input.avgRate)
  if (!Number.isFinite(avgRate) || avgRate <= 0 || avgRate > 1_000_000_000)
    return { ok: false, error: 'Kurs beli harus angka lebih dari 0' }

  const rawDate = input.buyDate
  const buyDate = rawDate === undefined || rawDate === null || rawDate === ''
    ? undefined
    : String(rawDate)
  if (buyDate !== undefined && !isValidDateKey(buyDate))
    return { ok: false, error: 'Tanggal beli tidak valid' }

  const notes = input.notes === undefined || input.notes === null ? '' : String(input.notes).trim()
  if (notes.length > 300)
    return { ok: false, error: 'Catatan maksimal 300 karakter' }

  // Always return owned primitive fields — Firebase Admin rejects `undefined`
  // inside set/update payloads, so an omitted optional date must become ''.
  return {
    ok: true,
    value: { currency: input.currency, amount, avgRate, buyDate: buyDate ?? '', notes },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Valuation
// ─────────────────────────────────────────────────────────────────────────────

export interface CurrencyMetrics {
  hasRate: boolean
  currentRate: number
  costBasis: number
  currentValue: number
  profitLoss: number
  profitLossPercent: number
}

/** Compute IDR value and unrealized P&L for a foreign-currency holding. */
export function computeCurrencyMetrics(
  amount: unknown,
  avgRate: unknown,
  currentRate: unknown,
): CurrencyMetrics {
  const qty = Number(amount)
  const buy = Number(avgRate)
  const now = Number(currentRate)
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0
  const safeBuy = Number.isFinite(buy) && buy > 0 ? buy : 0
  const hasRate = Number.isFinite(now) && now > 0
  const safeNow = hasRate ? now : 0

  const costBasis = safeQty * safeBuy
  const currentValue = safeQty * safeNow
  const profitLoss = currentValue - costBasis
  return {
    hasRate,
    currentRate: safeNow,
    costBasis,
    currentValue,
    profitLoss,
    profitLossPercent: costBasis > 0 ? (profitLoss / costBasis) * 100 : 0,
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  Quote normalisation
// ─────────────────────────────────────────────────────────────────────────────

export function normalizeFxRate(
  currency: CurrencyCode,
  rate: unknown,
  change: unknown,
  changePercent: unknown,
  source: FxRate['source'],
  updatedAt = new Date().toISOString(),
): FxRate | null {
  const value = Number(rate)
  if (!Number.isFinite(value) || value <= 0) return null
  const delta = Number(change)
  const pct = Number(changePercent)
  return {
    currency,
    rate: value,
    change: Number.isFinite(delta) ? delta : 0,
    changePercent: Number.isFinite(pct)
      ? pct
      : Number.isFinite(delta) && value - delta > 0
        ? (delta / (value - delta)) * 100
        : 0,
    previousRate: Number.isFinite(delta) && value - delta > 0 ? value - delta : undefined,
    updatedAt,
    source,
  }
}

/** Yahoo returns IDR per unit for these pairs; guard inverted/zero quotes. */
export function isValidIdrQuote(rate: unknown): boolean {
  const value = Number(rate)
  return Number.isFinite(value) && value > 0 && value < 1_000_000
}
