import { createHash }      from 'node:crypto'
import { NextResponse }    from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions }      from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import type { CreditCard, Transaction, WalletType } from '@/types'
import { isValidDateKey, safeNum } from '@/lib/utils'
import { todayDateKey } from '@/lib/date-key'
import { isDatabaseKey } from '@/lib/firebase-key'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined') return null
    return id
  } catch { return null }
}


// ── POST /api/credit-cards/[id]/pay ──────────────────────────────────────────
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getUserId()
  if (!userId)
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = await req.json()
    const { walletType, walletAccountId, amount, date, notes, requestId } = body
    if (walletAccountId != null && walletAccountId !== '' && !isDatabaseKey(walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })

    // Idempotency: the client sends one requestId per payment intent — a
    // timeout retry with the same id must not charge the card twice.
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)))
      return NextResponse.json({ success: false, error: 'Request pembayaran tidak valid' }, { status: 400 })

    if (!['cash', 'bank', 'ewallet'].includes(walletType))
      return NextResponse.json({ success: false, error: 'Sumber dompet tidak valid' }, { status: 400 })
    const amt = Number(amount)
    if (!Number.isFinite(amt) || amt <= 0)
      return NextResponse.json({ success: false, error: 'Jumlah pembayaran tidak valid' }, { status: 400 })
    if (date !== undefined && !isValidDateKey(date))
      return NextResponse.json({ success: false, error: 'Tanggal tidak valid' }, { status: 400 })

    const db      = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(
      db,
      userId,
      ['ledger'],
    )
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Pembayaran sedang diproses' }, { status: 409 })

    try {
      const openingBalance = walletAccountId
        ? await ensureOpeningBalance(db, userId, walletType as WalletType, walletAccountId)
        : 0
      const cardRef = db.ref(`users/${userId}/creditCards/${(await params).id}`)
      const [cardSnap, txSnap, accountSnap] = await Promise.all([
        cardRef.get(),
        db.ref(`users/${userId}/transactions`).get(),
        walletAccountId
          ? db.ref(`users/${userId}/walletAccounts/${walletAccountId}`).get()
          : Promise.resolve(null),
      ])

    if (!cardSnap.exists())
      return NextResponse.json({ success: false, error: 'Kartu tidak ditemukan' }, { status: 404 })

    const card: CreditCard = { ...cardSnap.val(), id: (await params).id }
    // Stored `used` may be undefined/NaN on legacy cards — read it safely or
    // every guard below fails open (`NaN <= 0` is false) and NaN gets written back.
    const cardUsed = safeNum(card.used)
    if (walletAccountId && (!accountSnap?.exists() || accountSnap.val()?.type !== walletType))
      return NextResponse.json({ success: false, error: 'Akun sumber tidak valid' }, { status: 400 })

    // Already processed? (same requestId replayed) — return the stored result.
    const payKey = requestId
      ? `ccpay_${createHash('sha256').update(`${userId}\0${(await params).id}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (payKey) {
      const prior = await db.ref(`users/${userId}/transactions/${payKey}`).get()
      if (prior.exists())
        return NextResponse.json({ success: true, data: { transaction: prior.val() } }, { status: 201 })
    }

    // ── Validations ────────────────────────────────────────────────────────
    if (cardUsed <= 0)
      return NextResponse.json({ success: false, error: 'Tidak ada tagihan yang perlu dibayar' }, { status: 400 })

    if (amt > cardUsed)
      return NextResponse.json({
        success: false,
        error: `Jumlah melebihi tagihan. Tagihan: Rp ${cardUsed.toLocaleString('id-ID')}`,
      }, { status: 400 })

    // Check wallet balance
    const walletBalance = calculateWalletBalance(
      txSnap.exists() ? Object.values(txSnap.val()) : [],
      walletType as WalletType,
      walletAccountId,
      openingBalance,
    )
    if (walletBalance < amt)
      return NextResponse.json({
        success: false,
        error: `Saldo tidak cukup. Saldo ${walletType}: Rp ${walletBalance.toLocaleString('id-ID')}`,
        currentBalance: walletBalance,
      }, { status: 400 })

    // ── Atomic update ──────────────────────────────────────────────────────
    // Record as a transfer transaction (reduces wallet balance, NOT counted as expense)
    //    type='transfer' without toWallet → real cash outflow to credit card company
    const txRef  = db.ref(`users/${userId}/transactions`)
    const newRef = payKey ? { key: payKey } : txRef.push()
    const now = new Date().toISOString()
    const payTx: Transaction = {
      id:          newRef.key!,
      userId,
      type:        'transfer',
      amount:      amt,
      categoryId:  'credit_card_payment',
      categoryName: 'Bayar Kartu Kredit',
      categoryIcon: '💳',
      description: notes || `Bayar ${card.name}`,
      date:        date || todayDateKey(),
      wallet:      walletType,
      ...(walletAccountId && { walletAccountId }),
      // Tag so expense stats & CC list can identify this
      tags:        ['credit_card_payment', `cc_${(await params).id}`],
      paymentMethod: 'wallet',
      creditCardId: (await params).id,
      creditCardName: card.name,
      createdAt:   now,
      updatedAt:   now,
    } as Transaction

    await db.ref().update({
      [`users/${userId}/creditCards/${(await params).id}/used`]: Math.max(0, cardUsed - amt),
      [`users/${userId}/creditCards/${(await params).id}/updatedAt`]: now,
      [`users/${userId}/transactions/${newRef.key}`]: payTx,
    })

      return NextResponse.json({ success: true, data: { transaction: payTx } }, { status: 201 })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[POST /api/credit-cards/[id]/pay]', String(err))
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
