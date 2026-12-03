import { NextResponse } from 'next/server'
import { purchaseInvestment } from '@/lib/investment-purchase'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calcSBN } from '@/lib/investment-calculator'
import { addMonthsToDateKey, isValidDateKey } from '@/lib/utils'
import type { SBNHolding } from '@/types'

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
    const snap = await getAdminDatabase().ref(`users/${userId}/portfolio/sbn`).get()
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
    const { seri, type, nominal, annualRate, taxRate, tenorMonths, startDate, notes, requestId } = body
    if (body.funding?.walletAccountId != null && body.funding.walletAccountId !== '' && !isDatabaseKey(body.funding.walletAccountId))
      return NextResponse.json({ success: false, error: 'ID akun tidak valid' }, { status: 400 })
    if (!seri || !nominal || !annualRate || !tenorMonths || !startDate)
      return NextResponse.json({ success: false, error: 'Semua field wajib diisi' }, { status: 400 })

    const parsedNominal     = parseFloat(nominal)
    const parsedRate        = parseFloat(annualRate)
    const parsedTaxRate     = parseFloat(taxRate || '10')
    const parsedTenor       = parseInt(tenorMonths)
    // NaN guard — non-numeric strings pass the truthiness check above.
    if (!Number.isFinite(parsedNominal) || parsedNominal <= 0 ||
        !Number.isFinite(parsedRate)    || parsedRate    <= 0 ||
        !Number.isFinite(parsedTaxRate) || parsedTaxRate <  0 ||
        !Number.isFinite(parsedTenor)   || parsedTenor   <= 0)
      return NextResponse.json({ success: false, error: 'Nominal, bunga, pajak, dan tenor harus angka valid' }, { status: 400 })
    const maturityDate      = addMonthsToDateKey(startDate, parsedTenor)
    const { grossReturn, taxAmount, netReturn, totalFinal } = calcSBN(parsedNominal, parsedRate, parsedTenor, parsedTaxRate)

    const db     = getAdminDatabase()
    const sbnRef = db.ref(`users/${userId}/portfolio/sbn`)
    // Replay-safe: a retry of the same intent (requestId) returns the stored holding.
    const holdingKey = requestId
      ? `sbn_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (holdingKey) {
      const priorSnap = await sbnRef.child(holdingKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: priorSnap.val() }, { status: 201 })
    }
    const newRef = holdingKey ? sbnRef.child(holdingKey) : sbnRef.push()
    const holding: SBNHolding = {
      id: newRef.key!, userId,
      seri: seri.toUpperCase(),
      type: type || 'ORI',
      nominal: parsedNominal,
      annualRate: parsedRate,
      taxRate: parsedTaxRate,
      tenorMonths: parsedTenor,
      startDate, maturityDate,
      grossReturn, taxAmount, netReturn, totalFinal,
      status: 'active',
      notes: notes || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    if (body.funding) {
      const result = await purchaseInvestment(db, userId, 'sbn', holding, parsedNominal, body.funding, requestId)
      return NextResponse.json(result.body, { status: result.status })
    }
    await newRef.set(holding)
    return NextResponse.json({ success: true, data: holding }, { status: 201 })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function PATCH(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  try {
    const body = await request.json() as Record<string, unknown>
    const id = typeof body.id === 'string' ? body.id : ''
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    if (body.status !== undefined && body.status !== 'active' && body.status !== 'matured')
      return NextResponse.json({ success: false, error: 'Status tidak valid' }, { status: 400 })

    // Whitelist mutable fields — never spread unknown keys into the holding.
    const ALLOWED = ['seri', 'type', 'nominal', 'annualRate', 'taxRate', 'tenorMonths', 'startDate', 'notes', 'status'] as const
    const updates: Record<string, unknown> = {}
    for (const key of ALLOWED) if (body[key] !== undefined) updates[key] = body[key]

    const db = getAdminDatabase()
    const release = updates.status === 'matured' ? null : await acquireFinancialLocks(db, userId, ['ledger'])
    if (updates.status !== 'matured' && !release) return NextResponse.json({ success: false, error: 'Investasi sedang diproses' }, { status: 409 })
    try {
    // Recompute derived fields whenever a financial input changes, so
    // netReturn/totalFinal/maturityDate never drift from nominal/rate/tenor.
    let calculationSource: SBNHolding | undefined
    const touchesFinancials = ['nominal', 'annualRate', 'taxRate', 'tenorMonths', 'startDate']
      .some((k) => updates[k] !== undefined)
    if (touchesFinancials) {
      const db   = getAdminDatabase()
      const snap = await db.ref(`users/${userId}/portfolio/sbn/${id}`).get()
      if (snap.exists()) {
        const cur = snap.val() as SBNHolding
        calculationSource = cur
        const n = Number(updates.nominal      ?? cur.nominal)
        const r = Number(updates.annualRate   ?? cur.annualRate)
        const t = Number(updates.taxRate      ?? cur.taxRate)
        const m = Number(updates.tenorMonths  ?? cur.tenorMonths)
        const s = String(updates.startDate    ?? cur.startDate)
        if (![n, r, t, m].every(Number.isFinite) || n <= 0 || r <= 0 || t < 0 || t > 100 || !Number.isInteger(m) || m <= 0 || !isValidDateKey(s))
          return NextResponse.json({ success: false, error: 'Nilai tidak valid' }, { status: 400 })
        const { grossReturn, taxAmount, netReturn, totalFinal } = calcSBN(n, r, m, t)
        Object.assign(updates, { nominal: n, annualRate: r, taxRate: t, tenorMonths: m, startDate: s,
          grossReturn, taxAmount, netReturn, totalFinal, maturityDate: addMonthsToDateKey(s, m) })
      }
    }

    updates.updatedAt = new Date().toISOString()
    if (updates.status === 'matured') {
      const db = getAdminDatabase()
      const snap = await db.ref(`users/${userId}/portfolio/sbn/${id}`).get()
      if (!snap.exists()) return NextResponse.json({ success: false, error: 'SBN tidak ditemukan' }, { status: 404 })
      try {
        const { payoutMaturedSBN } = await import('@/lib/notifications')
        await payoutMaturedSBN(db, userId, id, snap.val() as SBNHolding, updates, calculationSource)
      } catch (payoutErr) {
        if (payoutErr instanceof Error && payoutErr.message.startsWith('PAYOUT_STALE:'))
          return NextResponse.json({ success: false, error: 'Investasi berubah; ulangi pencairan' }, { status: 409 })
        if (payoutErr instanceof Error && payoutErr.message.startsWith('PAYOUT_REVIEW_REQUIRED:'))
          return NextResponse.json({ success: false, code: 'PAYOUT_REVIEW_REQUIRED', error: 'Pencairan lama perlu verifikasi. Saldo tidak ditambah otomatis.' }, { status: 409 })
        throw payoutErr
      }
    } else {
      const ref = db.ref(`users/${userId}/portfolio/sbn/${id}`)
      if (!(await ref.get()).exists()) return NextResponse.json({ success: false, error: 'SBN tidak ditemukan' }, { status: 404 })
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
      await db.ref(`users/${userId}/portfolio/sbn/${id}`).remove()
      return NextResponse.json({ success: true })
    } finally { await release().catch(() => {}) }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
