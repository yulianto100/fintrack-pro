import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { consumeRateLimit } from '@/lib/rate-limit'
import { getServerCache, setServerCache } from '@/lib/cache'
import type { StockPrice } from '@/types'
import { getZpiClient, normalizeIdxSymbol, stripIdxSuffix, type ZpiYahooQuoteResponse } from '@/lib/zpi'

const CACHE_TTL = 15

function toStockPrice(item: NonNullable<ZpiYahooQuoteResponse['items']>[number], fallbackSymbol: string): StockPrice | null {
  const currentPrice = item.last ?? 0
  if (!currentPrice) return null
  const change = item.change ?? 0
  const previousClose = currentPrice - change
  return {
    symbol: stripIdxSuffix(item.symbol || fallbackSymbol),
    name: item.name || fallbackSymbol,
    currentPrice,
    change,
    changePercent: item.changePercent ?? (previousClose ? (change / previousClose) * 100 : 0),
    volume: item.volume,
    updatedAt: new Date().toISOString(),
  }
}

async function fetchStockPricesZpi(symbols: string[]): Promise<Record<string, StockPrice | null> | null> {
  try {
    const zpi = getZpiClient()
    if (!zpi) return null
    const yahooSymbols = symbols.map(normalizeIdxSymbol)
    const res = await zpi.run<ZpiYahooQuoteResponse>('finance:yahoo-finance', 'quote', {
      symbols: yahooSymbols.join(','),
    })
    const out: Record<string, StockPrice | null> = {}
    for (const symbol of symbols) out[symbol.toUpperCase()] = null
    for (const item of res.items || []) {
      const key = stripIdxSuffix(item.symbol || '').toUpperCase()
      const price = toStockPrice(item, key)
      if (key) out[key] = price
    }
    return out
  } catch (error) {
    console.warn('[zpi:yahoo:batch] fetch failed:', error instanceof Error ? error.message : error)
    return null
  }
}

async function fetchStockPriceFallback(symbol: string): Promise<StockPrice | null> {
  try {
    const yahooSymbol = normalizeIdxSymbol(symbol)
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1d&range=1d`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      next: { revalidate: CACHE_TTL },
    })
    if (!res.ok) return null
    const data = await res.json()
    const meta = data?.chart?.result?.[0]?.meta
    if (!meta) return null
    const currentPrice = Number(meta.regularMarketPrice)
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null
    const rawPrev = Number(meta.previousClose ?? meta.chartPreviousClose)
    const previousClose = Number.isFinite(rawPrev) && rawPrev > 0 ? rawPrev : null
    const change = previousClose !== null ? currentPrice - previousClose : 0
    return {
      symbol: stripIdxSuffix(symbol),
      name: meta.longName || meta.shortName || symbol,
      currentPrice,
      change,
      changePercent: previousClose ? (change / previousClose) * 100 : 0,
      volume: meta.regularMarketVolume,
      updatedAt: new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export async function POST(request: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const { symbols } = await request.json()
    if (!Array.isArray(symbols) || symbols.length === 0 || symbols.length > 50 ||
        symbols.some((s: unknown) => typeof s !== 'string' || !/^[A-Za-z0-9^][A-Za-z0-9.^-]{0,19}$/.test(s))) {
      return NextResponse.json({ success: false, error: 'symbols array required' }, { status: 400 })
    }

    if (!await consumeRateLimit('stock-quotes', session.user.id, 30, 60_000))
      return NextResponse.json({ success: false, error: 'Terlalu banyak permintaan harga' }, { status: 429 })
    const uniqueSymbols = [...new Set(symbols.map((s: string) => s.toUpperCase()))]
    const prices: Record<string, StockPrice | null> = {}
    const misses: string[] = []

    for (const symbol of uniqueSymbols) {
      const key = `stock_${symbol}`
      const cached = getServerCache<StockPrice>(key)
      if (cached) prices[symbol] = cached
      else misses.push(symbol)
    }

    const zpiPrices = misses.length ? await fetchStockPricesZpi(misses) : null
    if (zpiPrices) {
      for (const symbol of misses) {
        const data = zpiPrices[symbol]
        if (data) {
          setServerCache(`stock_${symbol}`, data, CACHE_TTL)
          prices[symbol] = data
        }
      }
    }

    const pending = misses.filter((symbol) => !(symbol in prices))
    for (let i = 0; i < pending.length; i += 5) {
      await Promise.all(pending.slice(i, i + 5).map(async (symbol) => {
        const data = await fetchStockPriceFallback(symbol)
        if (data) setServerCache(`stock_${symbol}`, data, CACHE_TTL)
        prices[symbol] = data
      }))
    }

    return NextResponse.json({ success: true, data: prices, provider: zpiPrices ? 'zpi' : 'fallback' })
  } catch {
    return NextResponse.json({ success: false, error: 'Failed' }, { status: 500 })
  }
}
