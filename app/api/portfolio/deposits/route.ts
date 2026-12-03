import { NextResponse } from 'next/server'
import { purchaseInvestment } from '@/lib/investment-purchase'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateDepositMaturity, isValidDateKey } from '@/lib/utils'
import { checkDepositNominal, checkDepositRate, checkDepositTenor } from '@/lib/deposit-rules'
import type { Deposit } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export async function GET(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const status = new URL(request.url).searchParams.get('status') || 'active'
    const snap   = await getAdminDatabase().ref(`users/${userId}/portfolio/deposits`).get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })

    let deposits: Deposit[] = Object.values(snap.val())
    if (status !== 'all') deposits = deposits.filter((d) => d.status === status)
    deposits.sort((a, b) => new Date(a.maturityDate).getTime() - new Date(b.maturityDate).getTime())
    return NextResponse.json({ success: true, data: deposits })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const { bankName, nominal, interestRate, tenorMonths, startDate, notes,
            targetWallet, targetWalletAccountId, targetWalletAccountName, requestId } = body
    if ([targetWalletAccountId, body.funding?.walletAccountId].some((id) => id != null && id !== '' && !isDatabaseKey(id)))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })
    const missing = (v: unknown) => v === undefined || v === null || v === ''
    if (missing(bankName) || missing(nominal) || missing(interestRate) || missing(tenorMonths) || missing(startDate))
      return NextResponse.json({ success: false, error: 'Semua field wajib diisi' }, { status: 400 })
    // Numeric guards. Bunga 0% VALID — zero-interest deposits are common; the
    // round-10 `<= 0` check rejected them and surfaced only a generic toast.
    const nominalCheck = checkDepositNominal(nominal)
    if (!nominalCheck.ok) return NextResponse.json({ success: false, error: nominalCheck.error }, { status: 400 })
    const rateCheck = checkDepositRate(interestRate)
    if (!rateCheck.ok) return NextResponse.json({ success: false, error: rateCheck.error }, { status: 400 })
    const tenorCheck = checkDepositTenor(tenorMonths)
    if (!tenorCheck.ok) return NextResponse.json({ success: false, error: tenorCheck.error }, { status: 400 })
    if (!isValidDateKey(startDate))
      return NextResponse.json({ success: false, error: 'Tanggal mulai tidak valid' }, { status: 400 })
    const parsedNominal = nominalCheck.value
    const parsedRate    = rateCheck.value
    const parsedTenor   = tenorCheck.value

    const { maturityDate, finalValue, totalInterest } = calculateDepositMaturity(
      parsedNominal, parsedRate, parsedTenor, startDate
    )
    const db     = getAdminDatabase()
    const ref    = db.ref(`users/${userId}/portfolio/deposits`)
    // Replay-safe: a retry of the same intent (requestId) returns the stored deposit.
    const holdingKey = requestId
      ? `dep_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (holdingKey) {
      const priorSnap = await ref.child(holdingKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: priorSnap.val() }, { status: 201 })
    }
    const newRef = holdingKey ? ref.child(holdingKey) : ref.push()
    const deposit: Deposit = {
      id: newRef.key!, userId, bankName,
      nominal: parsedNominal, interestRate: parsedRate,
      tenorMonths: parsedTenor, startDate, maturityDate, finalValue, totalInterest,
      status: 'active', notes: notes || '', notificationSent: {},
      ...(targetWallet             && { targetWallet }),
      ...(targetWalletAccountId   && { targetWalletAccountId }),
      ...(targetWalletAccountName && { targetWalletAccountName }),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }
    if (body.funding) {
      const result = await purchaseInvestment(db, userId, 'deposits', deposit, parsedNominal, body.funding, requestId)
      return NextResponse.json(result.body, { status: result.status })
    }
    await newRef.set(deposit)
    return NextResponse.json({ success: true, data: deposit }, { status: 201 })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json()
    const id = typeof body.id === 'string' ? body.id : ''
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    const { nominal, interestRate, tenorMonths, startDate } = body

    // Whitelist mutable fields — never spread unknown keys into the holding.
    // A raw spread let a crafted body overwrite finalValue / netFinalValue /
    // maturityDate / payoutTransactionId, all of which drive the payout amount.
    const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() }
    if (typeof body.bankName === 'string' && body.bankName.trim()) updates.bankName = body.bankName.trim()
    if (typeof body.notes === 'string') updates.notes = body.notes
    if (body.status !== undefined) {
      if (body.status !== 'active' && body.status !== 'matured')
        return NextResponse.json({ success: false, error: 'Status tidak valid' }, { status: 400 })
      updates.status = body.status
    }

    // Always parse numeric fields as numbers to prevent string concatenation bugs
    const parsedNominal      = nominal      !== undefined ? parseFloat(nominal)      : undefined
    const parsedInterestRate = interestRate !== undefined ? parseFloat(interestRate) : undefined
    const parsedTenorMonths  = tenorMonths  !== undefined ? parseInt(tenorMonths)    : undefined

    if (parsedNominal      !== undefined && (!Number.isFinite(parsedNominal)      || parsedNominal      <= 0))
      return NextResponse.json({ success: false, error: 'Nominal tidak valid' }, { status: 400 })
    if (parsedInterestRate !== undefined && (!Number.isFinite(parsedInterestRate) || parsedInterestRate < 0))
      return NextResponse.json({ success: false, error: 'Bunga tidak boleh negatif' }, { status: 400 })
    if (parsedTenorMonths  !== undefined && (!Number.isFinite(parsedTenorMonths)  || parsedTenorMonths  <= 0))
      return NextResponse.json({ success: false, error: 'Tenor tidak valid' }, { status: 400 })
    if (parsedNominal      !== undefined) updates.nominal      = parsedNominal
    if (parsedInterestRate !== undefined) updates.interestRate = parsedInterestRate
    if (parsedTenorMonths  !== undefined) updates.tenorMonths  = parsedTenorMonths
    if (startDate          !== undefined) {
      if (!isValidDateKey(startDate)) return NextResponse.json({ success: false, error: 'Tanggal mulai tidak valid' }, { status: 400 })
      updates.startDate = startDate
    }

    const db = getAdminDatabase()
    const release = updates.status === 'matured' ? null : await acquireFinancialLocks(db, userId, ['ledger'])
    if (updates.status !== 'matured' && !release) return NextResponse.json({ success: false, error: 'Investasi sedang diproses' }, { status: 409 })
    try {
    // Recalculate derived fields whenever any financial input changes
    let calculationSource: Deposit | undefined
    const hasFinancialChange =
      parsedNominal !== undefined ||
      parsedInterestRate !== undefined ||
      parsedTenorMonths !== undefined ||
      startDate !== undefined

    if (hasFinancialChange) {
      const db   = getAdminDatabase()
      const snap = await db.ref(`users/${userId}/portfolio/deposits/${id}`).get()
      if (snap.exists()) {
        const current = snap.val() as Deposit
        calculationSource = current
        const n = parsedNominal      ?? current.nominal
        const r = parsedInterestRate ?? current.interestRate
        const t = parsedTenorMonths  ?? current.tenorMonths
        const s = startDate          ?? current.startDate
        const { maturityDate, finalValue, totalInterest } = calculateDepositMaturity(n, r, t, s)
        updates.maturityDate  = maturityDate
        updates.finalValue    = finalValue
        updates.totalInterest = totalInterest
      }
    }

    if (updates.status === 'matured') {
      const db = getAdminDatabase()
      const snap = await db.ref(`users/${userId}/portfolio/deposits/${id}`).get()
      if (!snap.exists()) return NextResponse.json({ success: false, error: 'Deposito tidak ditemukan' }, { status: 404 })
      try {
        const { payoutMaturedDeposit } = await import('@/lib/notifications')
        await payoutMaturedDeposit(db, userId, id, snap.val() as Deposit, updates, calculationSource)
      } catch (payoutErr) {
        if (payoutErr instanceof Error && payoutErr.message.startsWith('PAYOUT_STALE:'))
          return NextResponse.json({ success: false, error: 'Investasi berubah; ulangi pencairan' }, { status: 409 })
        if (payoutErr instanceof Error && payoutErr.message.startsWith('PAYOUT_REVIEW_REQUIRED:'))
          return NextResponse.json({ success: false, code: 'PAYOUT_REVIEW_REQUIRED', error: 'Pencairan lama perlu verifikasi. Saldo tidak ditambah otomatis.' }, { status: 409 })
        throw payoutErr
      }
    } else {
      const ref = db.ref(`users/${userId}/portfolio/deposits/${id}`)
      if (!(await ref.get()).exists()) return NextResponse.json({ success: false, error: 'Deposito tidak ditemukan' }, { status: 404 })
      await ref.update(updates)
    }

    return NextResponse.json({ success: true })
    } finally { if (release) await release().catch(() => {}) }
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
      await db.ref(`users/${userId}/portfolio/deposits/${id}`).remove()
      return NextResponse.json({ success: true })
    } finally { await release().catch(() => {}) }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
