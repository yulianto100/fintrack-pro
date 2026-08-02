import { scrapeAntam } from './antam'
import { scrapeGaleri24 } from './galeri24'
import { scrapeIamutakiGold } from './iamutaki'
import { scrapePegadaian } from './pegadaian'
import { scrapeTreasury } from './treasury'
import { scrapeUbs } from './ubs'
import type { VendorPriceResult, VendorScraper, VendorSource } from './types'
import { getZpiClient, type ZpiPegadaianGoldPrice } from '@/lib/zpi'

export const GOLD_VENDOR_SOURCES: VendorSource[] = ['antam', 'ubs', 'pegadaian', 'galeri24', 'treasury']

const FALLBACK_SCRAPERS: Record<VendorSource, VendorScraper> = {
  antam: scrapeAntam,
  ubs: scrapeUbs,
  pegadaian: scrapePegadaian,
  galeri24: scrapeGaleri24,
  treasury: scrapeTreasury,
}

function toVendorResult(source: VendorSource, price: ZpiPegadaianGoldPrice): VendorPriceResult | null {
  const buyPrice = price.buyPerGram
  const sellPrice = price.sellPerGram
  if (!buyPrice || !sellPrice) return null
  return {
    source,
    buyPrice,
    sellPrice,
    spread: price.spreadPerGram ?? (buyPrice - sellPrice),
    updatedAt: new Date().toISOString(),
    isLive: true,
    sourceUrl: 'zpi:pegadaian',
    vendorUpdatedAt: price.date || undefined,
  }
}

async function scrapeZpiPegadaian(): Promise<VendorPriceResult> {
  const zpi = getZpiClient()
  if (!zpi) throw new Error('ZPI client not configured')
  const price = await zpi.run<ZpiPegadaianGoldPrice>('finance:pegadaian', 'gold-price', {})
  const result = toVendorResult('pegadaian', price)
  if (!result) throw new Error('ZPI pegadaian returned no usable price')
  return result
}

export async function scrapeGoldVendor(source: VendorSource): Promise<VendorPriceResult> {
  // pegadaian: ZPI primary, then existing scrapers
  if (source === 'pegadaian') {
    try {
      return await scrapeZpiPegadaian()
    } catch (error) {
      console.warn(`[gold/pegadaian] zpi failed:`, error instanceof Error ? error.message : error)
    }
  }
  // all sources: existing iamutaki primary + per-vendor fallback
  try {
    return await scrapeIamutakiGold(source)
  } catch (error) {
    console.warn(`[gold/${source}] iamutaki failed:`, error instanceof Error ? error.message : error)
    return FALLBACK_SCRAPERS[source]()
  }
}
