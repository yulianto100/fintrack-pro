import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { mergeStock, calcStockSellProfit } from '@/lib/investment-calculator'
import { creditInvestmentSale } from '@/lib/notifications'
import type { StockHolding, WalletType } from '@/types'
import { todayDateKey } from '@/lib/date-key'
import { purchaseInvestment } from '@/lib/investment-purchase'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const snap = await getAdminDatabase().ref(`users/${userId}/portfolio/stocks`).get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })
    return NextResponse.json({ success: true, data: Object.values(snap.val()) })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const { symbol, lots, avgPrice, buyDate, notes, requestId } = body
    if (body.funding?.walletAccountId != null && body.funding.walletAccountId !== '' && !isDatabaseKey(body.funding.walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })
    if (!symbol || !lots || !avgPrice)
      return NextResponse.json({ success: false, error: 'symbol, lots, avgPrice wajib diisi' }, { status: 400 })
    // NaN guard — parseFloat('abc') is NaN and `NaN <= 0` is false, so the old
    // check let non-numeric input through and stored NaN permanently.
    const parsedLots     = parseInt(lots)
    const parsedAvgPrice = parseFloat(avgPrice)
    if (!Number.isFinite(parsedLots) || parsedLots <= 0 || !Number.isFinite(parsedAvgPrice) || parsedAvgPrice <= 0)
      return NextResponse.json({ success: false, error: 'Lot & harga rata-rata harus angka lebih dari 0' }, { status: 400 })

    const db          = getAdminDatabase()
    const ref         = db.ref(`users/${userId}/portfolio/stocks`)
    const cleanSymbol = symbol.toUpperCase().replace('.JK', '')

    // ── ALWAYS CREATE NEW ENTRY (no auto-merge) ──
    // Multiple purchases of same symbol are tracked as separate entries,
    // grouped in the UI by symbol (like gold holdings)
    // Replay-safe: a retry of the same intent (requestId) returns the stored
    // holding instead of creating a duplicate.
    const holdingKey = requestId
      ? `stk_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (holdingKey) {
      const priorSnap = await ref.child(holdingKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: priorSnap.val(), merged: false }, { status: 201 })
    }

    const newRef = holdingKey ? ref.child(holdingKey) : ref.push()
    const holding: StockHolding = {
      id: newRef.key!, userId,
      symbol: cleanSymbol,
      lots: parsedLots, avgPrice: parsedAvgPrice,
      buyDate: buyDate || todayDateKey(),
      notes: notes || '',
      realizedProfit: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    if (body.funding) {
      const result = await purchaseInvestment(db, userId, 'stocks', holding, parsedLots * 100 * parsedAvgPrice, body.funding, requestId)
      return NextResponse.json(result.body, { status: result.status })
    }
    const created = await newRef.transaction(current => current === null ? holding : undefined)
    if (!created.committed) {
      const current = await newRef.get()
      if (current.exists())
        return NextResponse.json({ success: true, data: current.val(), merged: false }, { status: 201 })
      return NextResponse.json({ success: false, error: 'Investasi sedang diproses' }, { status: 409 })
    }
    return NextResponse.json({ success: true, data: holding, merged: false }, { status: 201 })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const { id, action, ...updates } = body
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    if (action === 'sell' && body.targetWalletAccountId != null && body.targetWalletAccountId !== '' && !isDatabaseKey(body.targetWalletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })

    const db      = getAdminDatabase()
    const holdRef = db.ref(`users/${userId}/portfolio/stocks/${id}`)

    // ── PARTIAL SELL action ──
    // The sale proceeds are credited to the wallet HERE, server-side and
    // idempotently, in the same atomic write as the holding update. The
    // browser used to POST the income row separately with a silent catch —
    // a failure there lost the money while the holding was already reduced.
    if (action === 'sell') {
      const { sellLots, sellPrice, targetWallet, targetWalletAccountId, requestId } = body
      if (!sellLots || !sellPrice)
        return NextResponse.json({ success: false, error: 'sellLots dan sellPrice wajib diisi' }, { status: 400 })

      const parsedSellPrice = parseFloat(sellPrice)
      if (!Number.isFinite(parsedSellPrice) || parsedSellPrice <= 0)
        return NextResponse.json({ success: false, error: 'Harga jual tidak valid' }, { status: 400 })

      // Serialize sells on this account and replay-protect the whole mutation:
      // a retried request must not decrement the holding twice.
      const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
      if (!releaseLock) return NextResponse.json({ success: false, error: 'Sedang diproses, coba lagi sebentar' }, { status: 409 })
      try {
      // Deterministic per intent — a timeout retry reuses the same key and
      // hits the replay branch below instead of selling twice.
      const saleKey = requestId
        ? `stock_sale_${id}_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 24)}`
        : `stock_sale_${id}_${Date.now()}`
      const receiptPath = `users/${userId}/financialRequests/investment-sales/${saleKey}`
      const receipt = await db.ref(receiptPath).get()
      if (receipt.exists()) return NextResponse.json({ ...receipt.val(), replayed: true })
      const priorSale = await db.ref(`users/${userId}/transactions/${saleKey}`).get()
      if (priorSale.exists()) {
        return NextResponse.json({
          success: true, replayed: true, deleted: false, realizedProfit: 0,
          proceeds: Number(priorSale.val()?.amount) || 0, transactionId: saleKey,
        })
      }
      const snap = await holdRef.get()
      if (!snap.exists()) return NextResponse.json({ success: false, error: 'Holding tidak ditemukan' }, { status: 404 })

      const holding: StockHolding = snap.val()
      const lotsToSell = parseInt(sellLots)
      if (!Number.isFinite(lotsToSell) || lotsToSell <= 0)
        return NextResponse.json({ success: false, error: 'Jumlah lot tidak valid' }, { status: 400 })
      if (lotsToSell > holding.lots)
        return NextResponse.json({ success: false, error: 'Jumlah lot melebihi kepemilikan' }, { status: 400 })

      const { sharesSold, realizedProfit } = calcStockSellProfit(
        lotsToSell,
        parsedSellPrice,
        holding.avgPrice
      )

      const remainingLots = holding.lots - lotsToSell
      const cumulativeProfit = (holding.realizedProfit || 0) + realizedProfit

      const wallet = (['cash', 'bank', 'ewallet'].includes(targetWallet) ? targetWallet : 'bank') as WalletType
      const proceeds = sharesSold * parsedSellPrice

      // Never write a parent and its child in the same update (RTDB rejects it).
      const updates: Record<string, unknown> = {}
      if (remainingLots === 0) {
        updates[`users/${userId}/portfolio/stocks/${id}`] = null // delete
      } else {
        updates[`users/${userId}/portfolio/stocks/${id}/lots`] = remainingLots
        updates[`users/${userId}/portfolio/stocks/${id}/realizedProfit`] = cumulativeProfit
        updates[`users/${userId}/portfolio/stocks/${id}/updatedAt`] = new Date().toISOString()
      }

      const result = {
        success: true, deleted: remainingLots === 0, realizedProfit, sharesSold,
        ...(remainingLots > 0 && { remainingLots }),
        proceeds, transactionId: saleKey,
      }
      updates[receiptPath] = result
      await creditInvestmentSale(db, userId, saleKey, {
        amount: proceeds,
        description: `Hasil jual saham ${holding.symbol} (${lotsToSell} lot @ Rp ${parsedSellPrice.toLocaleString('id-ID')})`,
        wallet,
        walletAccountId: typeof targetWalletAccountId === 'string' && targetWalletAccountId ? targetWalletAccountId : undefined,
        tag: 'stock_sale',
      }, updates)

      return NextResponse.json(result)
      } finally {
        await releaseLock().catch(() => {})
      }
    }

    // ── Generic update (whitelisted — symbol/avgPrice/lots/buyDate/notes) ──
    const allowed: Record<string, unknown> = {}
    if (typeof updates.symbol === 'string' && updates.symbol.trim()) allowed.symbol = updates.symbol.trim().toUpperCase()
    if (updates.lots !== undefined) {
      const n = Number(updates.lots)
      if (!Number.isFinite(n) || n <= 0) return NextResponse.json({ success: false, error: 'Jumlah lot tidak valid' }, { status: 400 })
      allowed.lots = n
    }
    if (updates.avgPrice !== undefined) {
      const n = Number(updates.avgPrice)
      if (!Number.isFinite(n) || n <= 0) return NextResponse.json({ success: false, error: 'Harga rata-rata tidak valid' }, { status: 400 })
      allowed.avgPrice = n
    }
    if (typeof updates.buyDate === 'string') allowed.buyDate = updates.buyDate
    if (typeof updates.notes === 'string') allowed.notes = updates.notes
    if (Object.keys(allowed).length === 0)
      return NextResponse.json({ success: false, error: 'Tidak ada perubahan valid' }, { status: 400 })
    const release = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!release) return NextResponse.json({ success: false, error: 'Investasi sedang diproses' }, { status: 409 })
    try {
      if (!(await holdRef.get()).exists()) return NextResponse.json({ success: false, error: 'Holding tidak ditemukan' }, { status: 404 })
      await holdRef.update({ ...allowed, updatedAt: new Date().toISOString() })
      return NextResponse.json({ success: true })
    } finally { await release().catch(() => {}) }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const id = new URL(request.url).searchParams.get('id')
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    const db = getAdminDatabase()
    const release = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!release) return NextResponse.json({ success: false, error: 'Investasi sedang diproses' }, { status: 409 })
    try {
      await db.ref(`users/${userId}/portfolio/stocks/${id}`).remove()
      return NextResponse.json({ success: true })
    } finally { await release().catch(() => {}) }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
