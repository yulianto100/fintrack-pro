import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calcGoldSellProfit } from '@/lib/investment-calculator'
import { creditInvestmentSale } from '@/lib/notifications'
import type { GoldHolding, WalletType } from '@/types'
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
    const snap = await getAdminDatabase().ref(`users/${userId}/portfolio/gold`).get()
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
    const { grams, source, goldType, buyPrice, buyDate, notes, requestId } = body
    if (body.funding?.walletAccountId != null && body.funding.walletAccountId !== '' && !isDatabaseKey(body.funding.walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })

    const parsedGrams = parseFloat(grams)
    // NaN guard — NaN <= 0 is false, so 'abc' would slip through.
    if (!grams || !Number.isFinite(parsedGrams) || parsedGrams <= 0)
      return NextResponse.json({ success: false, error: 'Jumlah gram harus lebih dari 0' }, { status: 400 })
    if (!source)
      return NextResponse.json({ success: false, error: 'Provider wajib dipilih' }, { status: 400 })

    const db     = getAdminDatabase()
    const goldRef = db.ref(`users/${userId}/portfolio/gold`)
    // Replay-safe: a retry of the same intent (requestId) returns the stored holding.
    const holdingKey = requestId
      ? `gld_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (holdingKey) {
      const priorSnap = await goldRef.child(holdingKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: priorSnap.val() }, { status: 201 })
    }
    const newRef = holdingKey ? goldRef.child(holdingKey) : goldRef.push()

    const holding: Record<string, unknown> = {
      id:             newRef.key!,
      userId,
      grams:          parsedGrams,
      source,
      goldType:       goldType || 'fisik',
      buyDate:        buyDate  || todayDateKey(),
      notes:          notes    || '',
      realizedProfit: 0,
      createdAt:      new Date().toISOString(),
      updatedAt:      new Date().toISOString(),
    }

    const parsedBuyPrice = buyPrice !== undefined && buyPrice !== '' && buyPrice !== null
      ? parseFloat(String(buyPrice))
      : NaN
    if (!isNaN(parsedBuyPrice) && parsedBuyPrice > 0) {
      holding.buyPrice = parsedBuyPrice
    }

    if (body.funding) {
      const result = await purchaseInvestment(db, userId, 'gold', { ...holding, id: newRef.key! }, parsedGrams * parsedBuyPrice, body.funding, requestId)
      return NextResponse.json(result.body, { status: result.status })
    }
    const created = await newRef.transaction(current => current === null ? holding : undefined)
    if (!created.committed) {
      const current = await newRef.get()
      if (current.exists())
        return NextResponse.json({ success: true, data: current.val() }, { status: 201 })
      return NextResponse.json({ success: false, error: 'Investasi sedang diproses' }, { status: 409 })
    }
    return NextResponse.json({ success: true, data: holding }, { status: 201 })
  } catch (err) {
    console.error('[POST /api/portfolio/gold]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const { id, action } = body
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    if (action === 'sell' && body.targetWalletAccountId != null && body.targetWalletAccountId !== '' && !isDatabaseKey(body.targetWalletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })

    const db      = getAdminDatabase()
    const holdRef = db.ref(`users/${userId}/portfolio/gold/${id}`)

    // ── PARTIAL SELL action ──
    // Proceeds are credited to the wallet HERE, server-side and idempotently,
    // in the same atomic write as the holding update — the browser must never
    // be the one creating the income row (silent failure lost the money).
    if (action === 'sell') {
      const { sellGrams, sellPrice, targetWallet, targetWalletAccountId, requestId } = body
      if (!sellGrams || !sellPrice)
        return NextResponse.json({ success: false, error: 'sellGrams dan sellPrice wajib diisi' }, { status: 400 })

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
        ? `gold_sale_${id}_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 24)}`
        : `gold_sale_${id}_${Date.now()}`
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

      const holding: GoldHolding = snap.val()
      const gramsToSell = parseFloat(sellGrams)
      if (!Number.isFinite(gramsToSell) || gramsToSell <= 0)
        return NextResponse.json({ success: false, error: 'Jumlah gram tidak valid' }, { status: 400 })

      if (gramsToSell > holding.grams)
        return NextResponse.json({ success: false, error: 'Gram melebihi kepemilikan' }, { status: 400 })

      const { realizedProfit } = calcGoldSellProfit(
        gramsToSell,
        parsedSellPrice,
        holding.buyPrice || 0
      )

      const remainingGrams = holding.grams - gramsToSell
      const cumulativeProfit = (holding.realizedProfit || 0) + realizedProfit
      const wallet = (['cash', 'bank', 'ewallet'].includes(targetWallet) ? targetWallet : 'bank') as WalletType
      const proceeds = gramsToSell * parsedSellPrice

      // Never write a parent and its child in the same update (RTDB rejects it).
      const updates: Record<string, unknown> = {}
      if (remainingGrams <= 0.0001) {
        updates[`users/${userId}/portfolio/gold/${id}`] = null // delete
      } else {
        updates[`users/${userId}/portfolio/gold/${id}/grams`] = remainingGrams
        updates[`users/${userId}/portfolio/gold/${id}/realizedProfit`] = cumulativeProfit
        updates[`users/${userId}/portfolio/gold/${id}/updatedAt`] = new Date().toISOString()
      }

      const result = {
        success: true, deleted: remainingGrams <= 0.0001, realizedProfit,
        ...(remainingGrams > 0.0001 && { remainingGrams }),
        proceeds, transactionId: saleKey,
      }
      updates[receiptPath] = result
      await creditInvestmentSale(db, userId, saleKey, {
        amount: proceeds,
        description: `Hasil jual emas ${holding.source} (${gramsToSell}gr @ Rp ${parsedSellPrice.toLocaleString('id-ID')}/gr)`,
        wallet,
        walletAccountId: typeof targetWalletAccountId === 'string' && targetWalletAccountId ? targetWalletAccountId : undefined,
        tag: 'gold_sale',
      }, updates)

      return NextResponse.json(result)
      } finally {
        await releaseLock().catch(() => {})
      }
    }

    // ── Generic update (whitelisted — grams/buyPrice/buyDate/notes/goldType/source) ──
    const allowed: Record<string, unknown> = {}
    if (body.grams !== undefined) {
      const n = Number(body.grams)
      if (!Number.isFinite(n) || n <= 0) return NextResponse.json({ success: false, error: 'Jumlah gram tidak valid' }, { status: 400 })
      allowed.grams = n
    }
    if (body.buyPrice !== undefined && body.buyPrice !== null) {
      const n = Number(body.buyPrice)
      if (!Number.isFinite(n) || n < 0) return NextResponse.json({ success: false, error: 'Harga beli tidak valid' }, { status: 400 })
      allowed.buyPrice = n
    }
    if (typeof body.buyDate === 'string') allowed.buyDate = body.buyDate
    if (typeof body.notes === 'string') allowed.notes = body.notes
    if (typeof body.goldType === 'string') allowed.goldType = body.goldType
    if (typeof body.source === 'string') allowed.source = body.source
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
      await db.ref(`users/${userId}/portfolio/gold/${id}`).remove()
      return NextResponse.json({ success: true })
    } finally { await release().catch(() => {}) }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
