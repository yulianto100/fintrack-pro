import { NextResponse } from 'next/server'
import { getServerCache, setServerCache } from '@/lib/cache'
import type { StockPrice } from '@/types'
import { getZpiClient, normalizeIdxSymbol, stripIdxSuffix, type ZpiYahooQuoteItem, type ZpiYahooQuoteResponse } from '@/lib/zpi'

const CACHE_TTL = 15 // 15 seconds for stocks

// Method 0 (PRIMARY): ZPI Yahoo Finance aggregator
async function fetchStockPriceZpi(symbol: string): Promise<StockPrice | null> {
  try {
    const zpi = getZpiClient()
    if (!zpi) return null

    const yahooSymbol = normalizeIdxSymbol(symbol)
    const res = await zpi.run<ZpiYahooQuoteResponse>('finance:yahoo-finance', 'quote', {
      symbols: yahooSymbol,
    })

    const item: ZpiYahooQuoteItem | undefined = res?.items?.[0]
    if (!item) return null

    const currentPrice = Number(item.last ?? 0)
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null
    const change = Number(item.change ?? 0)
    const previousClose = currentPrice - change
    const changePercent = item.changePercent ?? (previousClose ? (change / previousClose) * 100 : 0)

    return {
      symbol: stripIdxSuffix(item.symbol || symbol),
      name: item.name || symbol,
      currentPrice,
      change,
      changePercent,
      volume: item.volume,
      updatedAt: new Date().toISOString(),
    }
  } catch (error) {
    console.warn(`[zpi:yahoo] fetch failed for ${symbol}:`, error instanceof Error ? error.message : error)
    return null
  }
}

async function fetchStockPrice(symbol: string): Promise<StockPrice | null> {
  // Method 0 (PRIMARY): ZPI Yahoo Finance aggregator
  const zpiPrice = await fetchStockPriceZpi(symbol)
  if (zpiPrice) return zpiPrice

  // Method 1: Yahoo Finance (via unofficial API) — FALLBACK
  try {
    const yahooSymbol = symbol.endsWith('.JK') ? symbol : `${symbol}.JK`
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1d&range=1d`
    
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Accept': 'application/json',
      },
      next: { revalidate: 15 },
    })
    
    if (!res.ok) throw new Error('Yahoo Finance fetch failed')
    
    const data = await res.json()
    const result = data?.chart?.result?.[0]
    
    if (!result) throw new Error('No data from Yahoo Finance')
    
    const meta = result.meta
    const currentPrice = Number(meta.regularMarketPrice)
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) throw new Error('Invalid price from Yahoo Finance')
    const rawPrev = Number(meta.previousClose ?? meta.chartPreviousClose)
    const previousClose = Number.isFinite(rawPrev) && rawPrev > 0 ? rawPrev : null
    const change = previousClose ? currentPrice - previousClose : 0
    const changePercent = previousClose ? (change / previousClose) * 100 : 0
    
    return {
      symbol: symbol.toUpperCase(),
      name: meta.longName || meta.shortName || symbol,
      currentPrice,
      change,
      changePercent,
      volume: meta.regularMarketVolume,
      updatedAt: new Date().toISOString(),
    }
  } catch (error) {
    console.error(`Yahoo Finance error for ${symbol}:`, error)
  }
  
  // Method 2: Alpha Vantage (if API key provided) — FALLBACK 2
  if (process.env.ALPHA_VANTAGE_API_KEY) {
    try {
      const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${symbol}.JK&apikey=${process.env.ALPHA_VANTAGE_API_KEY}`
      const res = await fetch(url)
      const data = await res.json()
      const quote = data['Global Quote']
      
      if (quote && quote['05. price']) {
        const currentPrice = parseFloat(quote['05. price'])
        const change = parseFloat(quote['09. change'])
        const changePercent = parseFloat(quote['10. change percent'].replace('%', ''))
        
        return {
          symbol: symbol.toUpperCase(),
          name: symbol,
          currentPrice,
          change,
          changePercent,
          updatedAt: new Date().toISOString(),
        }
      }
    } catch (error) {
      console.error(`Alpha Vantage error for ${symbol}:`, error)
    }
  }
  
  return null
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ symbol: string }> }
) {
  const symbol = (await params).symbol.toUpperCase()
  const cacheKey = `stock_${symbol}`
  
  // Check cache
  const cached = getServerCache<StockPrice>(cacheKey)
  if (cached) {
    return NextResponse.json({ success: true, data: cached, cached: true })
  }
  
  try {
    const price = await fetchStockPrice(symbol)
    
    if (!price) {
      return NextResponse.json(
        { success: false, error: `Could not fetch price for ${symbol}` },
        { status: 404 }
      )
    }
    
    setServerCache(cacheKey, price, CACHE_TTL)
    
    return NextResponse.json({ success: true, data: price, cached: false })
  } catch (error) {
    return NextResponse.json(
      { success: false, error: 'Failed to fetch stock price' },
      { status: 500 }
    )
  }
}

// Batch fetch multiple stocks
export async function POST(request: Request) {
  try {
    const { symbols } = await request.json()
    
    if (!Array.isArray(symbols) || symbols.length === 0) {
      return NextResponse.json({ success: false, error: 'symbols array required' }, { status: 400 })
    }
    
    const results = await Promise.allSettled(
      symbols.map(async (symbol: string) => {
        const cacheKey = `stock_${symbol.toUpperCase()}`
        const cached = getServerCache<StockPrice>(cacheKey)
        if (cached) return { symbol, data: cached, cached: true }
        
        const data = await fetchStockPrice(symbol)
        if (data) setServerCache(cacheKey, data, CACHE_TTL)
        return { symbol, data, cached: false }
      })
    )
    
    const prices: Record<string, StockPrice | null> = {}
    results.forEach((result, index) => {
      const symbol = symbols[index].toUpperCase()
      if (result.status === 'fulfilled') {
        prices[symbol] = result.value.data
      } else {
        prices[symbol] = null
      }
    })
    
    return NextResponse.json({ success: true, data: prices })
  } catch (error) {
    return NextResponse.json({ success: false, error: 'Failed to fetch stock prices' }, { status: 500 })
  }
}
