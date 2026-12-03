'use client'

import { useEffect, useCallback, useRef, useState } from 'react'
import { useStore } from '@/store/useStore'
import type { GoldPriceMap, StockPrice } from '@/types'

const GOLD_POLL_MS  = 10_000  // 10s per spec
const STOCK_POLL_MS = 15_000

interface GoldPricesResponse {
  success?: boolean
  data?: GoldPriceMap
  meta?: {
    isLive?: boolean
  }
}

// ─── Gold prices (global Zustand store) ──────────────────────────────────────
export function useGoldPrices() {
  const { goldPrices, goldLastUpdated, goldIsLive, goldLoading, setGoldPrices } = useStore()
  const pricesRef = useRef(goldPrices)
  pricesRef.current = goldPrices
  const timer = useRef<NodeJS.Timeout>()

  const fetch_ = useCallback(async () => {
    try {
      const res  = await fetch('/api/prices/gold', { cache: 'no-store' })
      const json = await res.json() as GoldPricesResponse
      if (!res.ok || !json.success || !json.data) throw new Error('Harga emas tidak tersedia')
      const hasLiveVendor = Object.values(json.data).some((price) => price.isLive)
      setGoldPrices(json.data, json.meta?.isLive ?? hasLiveVendor)
    } catch (err) {
      const stale = Object.fromEntries(Object.entries(pricesRef.current || {}).map(([source, price]) =>
        [source, { ...price, isLive: false, staleSince: price.staleSince || new Date().toISOString() }]))
      setGoldPrices(stale, false)
      console.error('[useGoldPrices]', err)
    }
  }, [setGoldPrices])

  useEffect(() => {
    fetch_()
    timer.current = setInterval(fetch_, GOLD_POLL_MS)
    return () => clearInterval(timer.current)
  }, [fetch_])

  return {
    prices:      goldPrices,
    loading:     goldLoading,
    lastUpdated: goldLastUpdated,
    isLive:      goldIsLive,
    refetch:     fetch_,
  }
}

// ─── Stock prices ─────────────────────────────────────────────────────────────
export function useStockPrices(symbols: string[]) {
  const { stockPrices, setStockPrices } = useStore()
  const pricesRef = useRef(stockPrices)
  pricesRef.current = stockPrices
  const [loading, setLoading] = useState(symbols.length > 0)
  const timer      = useRef<NodeJS.Timeout>()
  const symbolsKey = [...symbols].sort().join(',')

  const fetch_ = useCallback(async () => {
    if (symbols.length === 0) { setLoading(false); return }
    try {
      const unique = [...new Set(symbols)]
      const prices: Record<string, StockPrice | null> = {}
      for (let i = 0; i < unique.length; i += 50) {
        const res = await fetch('/api/prices/stock/batch', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ symbols: unique.slice(i, i + 50) }),
        })
        const json = await res.json()
        if (!res.ok || !json.success) throw new Error(json.error || 'Harga saham tidak tersedia')
        for (const symbol of unique.slice(i, i + 50)) {
          const value = json.data?.[symbol]
          const previous = pricesRef.current[symbol]
          prices[symbol] = value ? { ...value, isStale: false } : previous ? { ...previous, isStale: true } : null
        }
      }
      setStockPrices(prices)
    } catch (err) {
      const stale = Object.fromEntries(symbols.map(symbol => [symbol, pricesRef.current[symbol] ? { ...pricesRef.current[symbol]!, isStale: true } : null]))
      setStockPrices(stale)
      console.error('[useStockPrices]', err)
    } finally {
      setLoading(false)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolsKey, setStockPrices])

  useEffect(() => {
    setLoading(symbols.length > 0)
    fetch_()
    timer.current = setInterval(fetch_, STOCK_POLL_MS)
    return () => clearInterval(timer.current)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetch_])

  return { prices: stockPrices, loading, refetch: fetch_ }
}

// ─── Single stock (for detail view) ──────────────────────────────────────────
export function useSingleStockPrice(symbol: string | null) {
  const [price,   setPrice  ] = useState<StockPrice | null>(null)
  const [loading, setLoading] = useState(!!symbol)

  useEffect(() => {
    if (!symbol) return
    const fetch_ = async () => {
      try {
        const res  = await fetch(`/api/prices/stock/${symbol}`)
        const json = await res.json()
        if (json.success) setPrice(json.data)
      } finally { setLoading(false) }
    }
    fetch_()
    const t = setInterval(fetch_, STOCK_POLL_MS)
    return () => clearInterval(t)
  }, [symbol])

  return { price, loading }
}
