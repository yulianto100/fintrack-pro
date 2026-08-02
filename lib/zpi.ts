import { ZpiClient } from 'zpi-sdk'

let client: ZpiClient | null = null

export function getZpiClient(): ZpiClient | null {
  const apiKey = process.env.ZPI_API_KEY
  if (!apiKey) return null
  client ??= new ZpiClient({ apiKey, timeoutMs: 10_000, maxRetries: 1 })
  return client
}

export interface ZpiYahooQuoteResponse {
  items?: ZpiYahooQuoteItem[]
}

export interface ZpiYahooQuoteItem {
  symbol?: string
  name?: string
  last?: number
  change?: number
  changePercent?: number
  volume?: number
}

export interface ZpiPegadaianGoldPrice {
  source?: string
  currency?: string
  metal?: string
  buyPerGram?: number
  sellPerGram?: number
  spreadPerGram?: number
  date?: string
  unitGram?: number
}

export interface ZpiYahooQuoteResponse {
  items?: ZpiYahooQuoteItem[]
}

export interface ZpiPegadaianGoldPrice {
  source?: string
  currency?: string
  buyPerGram?: number
  sellPerGram?: number
  spreadPerGram?: number
  date?: string
}

export function normalizeIdxSymbol(symbol: string): string {
  const cleaned = symbol.trim().toUpperCase()
  return (cleaned.includes('.') ? cleaned : `${cleaned}.JK`)
}

export function stripIdxSuffix(symbol: string): string {
  return symbol.toUpperCase().replace(/\.JK$/, '')
}
