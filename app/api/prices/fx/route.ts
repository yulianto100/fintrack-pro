import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { consumeRateLimit } from '@/lib/rate-limit'
import { getServerCache, setServerCache } from '@/lib/cache'
import { getZpiClient, type ZpiYahooQuoteResponse } from '@/lib/zpi'
import {
  FX_CURRENCIES,
  FX_CURRENCY_CODES,
  fxCurrencyMeta,
  normalizeFxRate,
  type FxCurrencyMeta,
} from '@/lib/fx'
import type { CurrencyCode, FxRate, FxRateMap } from '@/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const RESPONSE_TTL   = 60
const RATE_TTL       = 5 * 60
const LAST_KNOWN_TTL = 7 * 24 * 60 * 60

const RESPONSE_KEY = 'fx_rates_v1'
const LAST_KNOWN_KEY = 'fx_rates_v1_last'
const rateKey = (code: CurrencyCode) => `fx_rate_${code}_v1`

interface FxMeta {
  provider: 'zpi' | 'yahoo' | 'mixed' | 'last-known'
  stale: CurrencyCode[]
  missing: CurrencyCode[]
  isLive: boolean
  updatedAt: string
}

interface CachedFxResponse {
  data: FxRateMap
  meta: FxMeta
}

function symbolLookup(): Map<string, CurrencyCode> {
  const map = new Map<string, CurrencyCode>()
  for (const meta of FX_CURRENCIES) {
    map.set(meta.yahooSymbol.toUpperCase(), meta.code)
    map.set(meta.yahooSymbol.replace('=X', '').toUpperCase(), meta.code)
  }
  return map
}

const SYMBOL_TO_CODE = symbolLookup()

function currencyForItem(symbol: unknown): CurrencyCode | null {
  const raw = String(symbol || '').trim().toUpperCase()
  if (!raw) return null
  const exact = SYMBOL_TO_CODE.get(raw)
  if (exact) return exact
  // Some aggregators strip the "=X" suffix or append a market prefix.
  for (const meta of FX_CURRENCIES) {
    if (raw === meta.code || raw.endsWith(`${meta.code}IDR=X`) || raw.endsWith(`${meta.code}IDR`)) {
      return meta.code
    }
  }
  return null
}

async function fetchZpiRates(codes: CurrencyCode[]): Promise<Partial<Record<CurrencyCode, FxRate>>> {
  const out: Partial<Record<CurrencyCode, FxRate>> = {}
  if (!codes.length) return out
  const zpi = getZpiClient()
  if (!zpi) return out

  try {
    const symbols = codes.map((code) => fxCurrencyMeta(code).yahooSymbol)
    const res = await zpi.run<ZpiYahooQuoteResponse>('finance:yahoo-finance', 'quote', {
      symbols: symbols.join(','),
    })
    for (const item of res?.items || []) {
      const code = currencyForItem(item.symbol)
      if (!code || !codes.includes(code)) continue
      const rate = normalizeFxRate(code, item.last, item.change, item.changePercent, 'zpi')
      if (rate) out[code] = rate
    }
  } catch (error) {
    console.warn('[fx:zpi] quote failed:', error instanceof Error ? error.message : error)
  }
  return out
}

async function fetchYahooRate(meta: FxCurrencyMeta): Promise<FxRate | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(meta.yahooSymbol)}?interval=1d&range=1d`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      next: { revalidate: RATE_TTL },
    })
    if (!res.ok) return null
    const json = await res.json()
    const chart = json?.chart?.result?.[0]?.meta
    if (!chart) return null
    const price = Number(chart.regularMarketPrice)
    const rawPrev = Number(chart.previousClose ?? chart.chartPreviousClose)
    const previous = Number.isFinite(rawPrev) && rawPrev > 0 ? rawPrev : undefined
    const change = previous ? price - previous : 0
    return normalizeFxRate(
      meta.code,
      price,
      change,
      previous ? (change / previous) * 100 : 0,
      'yahoo',
      chart.regularMarketTime ? new Date(chart.regularMarketTime * 1000).toISOString() : undefined,
    )
  } catch (error) {
    console.warn(`[fx:yahoo] ${meta.code} failed:`, error instanceof Error ? error.message : error)
    return null
  }
}

function markStale(rate: FxRate): FxRate {
  return { ...rate, isStale: true, source: 'last-known' }
}

export async function GET() {
  const session = await getServerSession(authOptions)
  const userId = session?.user?.id
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  if (!await consumeRateLimit('fx-rates', userId, 30, 60_000))
    return NextResponse.json({ success: false, error: 'Terlalu banyak permintaan kurs' }, { status: 429 })

  const cached = getServerCache<CachedFxResponse>(RESPONSE_KEY)
  if (cached) {
    return NextResponse.json({ success: true, data: cached.data, meta: cached.meta, cached: true })
  }

  const data: FxRateMap = {}
  const missing: CurrencyCode[] = []

  for (const code of FX_CURRENCY_CODES) {
    const hit = getServerCache<FxRate>(rateKey(code))
    if (hit) data[code] = hit
    else missing.push(code)
  }

  let provider: FxMeta['provider'] = 'last-known'
  if (missing.length) {
    const zpiRates = await fetchZpiRates(missing)
    if (Object.keys(zpiRates).length) provider = 'zpi'
    for (const code of missing) {
      const rate = zpiRates[code]
      if (!rate) continue
      data[code] = rate
      setServerCache(rateKey(code), rate, RATE_TTL)
    }

    const pending = missing.filter((code) => !data[code])
    if (pending.length) {
      const yahoo = await Promise.all(pending.map((code) => fetchYahooRate(fxCurrencyMeta(code))))
      let yahooHits = 0
      yahoo.forEach((rate, index) => {
        if (!rate) return
        const code = pending[index]
        data[code] = rate
        setServerCache(rateKey(code), rate, RATE_TTL)
        yahooHits++
      })
      if (yahooHits) provider = provider === 'zpi' ? 'mixed' : 'yahoo'
    }
  } else {
    provider = 'zpi'
  }

  // Persist genuine quotes only — never re-store last-known as fresh. Merge
  // with the previous map so a partial refresh cannot drop still-usable
  // fallbacks for the currencies that failed this round.
  const reusable: FxRateMap = {}
  for (const code of FX_CURRENCY_CODES) {
    const rate = data[code]
    if (rate && !rate.isStale) reusable[code] = rate
  }
  if (Object.keys(reusable).length) {
    const priorKnown = getServerCache<FxRateMap>(LAST_KNOWN_KEY) || {}
    setServerCache(LAST_KNOWN_KEY, { ...priorKnown, ...reusable }, LAST_KNOWN_TTL)
  }

  const stale: CurrencyCode[] = []
  const unreachable: CurrencyCode[] = []
  for (const code of FX_CURRENCY_CODES) {
    if (data[code]) {
      if (data[code]!.isStale) stale.push(code)
      continue
    }
    const lastKnown = getServerCache<FxRateMap>(LAST_KNOWN_KEY)?.[code]
    if (lastKnown) {
      data[code] = markStale(lastKnown)
      stale.push(code)
      continue
    }
    unreachable.push(code)
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json(
      { success: false, error: 'Kurs valas sedang tidak tersedia' },
      { status: 503 },
    )
  }

  const timestamps = Object.values(data)
    .map((rate) => (rate ? new Date(rate.updatedAt).getTime() : 0))
    .filter((value) => Number.isFinite(value) && value > 0)
  const meta: FxMeta = {
    provider,
    stale,
    missing: unreachable,
    isLive: stale.length === 0 && unreachable.length === 0,
    updatedAt: timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : new Date().toISOString(),
  }

  setServerCache(RESPONSE_KEY, { data, meta }, RESPONSE_TTL)

  return NextResponse.json({
    success: true,
    data,
    meta,
    cached: false,
  })
}
