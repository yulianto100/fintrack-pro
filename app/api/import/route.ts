import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { smartCategorize } from '@/lib/csv-parser'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import type { Transaction, ImportLog } from '@/types'
import { isValidDateKey } from '@/lib/utils'
import { hasCreditCardPaymentMarker } from '@/lib/transaction-rules'

// Deterministic per-row fingerprint: re-importing the same CSV is a no-op
// instead of duplicating every transaction.
function importFingerprint(row: ImportRow, amount: number, wallet: string): string {
  return createHash('sha256')
    .update(`${row.date}|${row.description}|${amount}|${wallet}|${row.type || ''}`)
    .digest('hex')
    .slice(0, 24)
}

// Reproduce the old parser only to detect historical conflicts, never to write new amounts.
function legacyParsedAmount(raw: string): number {
  let clean = raw.trim().replace(/['"RpIDR\s]/gi, '')
  const dot = clean.lastIndexOf('.')
  const comma = clean.lastIndexOf(',')
  if (dot > comma) clean = clean.replace(/,/g, '').replace('.', '___').replace(/\./g, '').replace('___', '.')
  else if (comma > dot) clean = clean.replace(/\./g, '').replace(',', '.')
  else clean = clean.replace(/[.,]/g, '')
  const value = parseFloat(clean)
  return Number.isFinite(value) ? Math.abs(value) : 0
}

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

export interface ImportRow {
  date:        string
  description: string
  amount:      number
  rawAmount?:  string
  type?:       'income' | 'expense' | 'transfer'
  category?:   string
  wallet?:     string
}

// POST /api/import — save imported transactions
export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { rows, fileName } = await request.json() as { rows: ImportRow[]; fileName: string }

    if (!Array.isArray(rows) || rows.length === 0)
      return NextResponse.json({ success: false, error: 'rows array required' }, { status: 400 })
    if (rows.length > 1000)
      return NextResponse.json({ success: false, error: 'Maksimal 1000 baris' }, { status: 400 })
    if (rows.some((row) => row.type !== undefined && !['income', 'expense', 'transfer'].includes(row.type)))
      return NextResponse.json({ success: false, error: 'Tipe transaksi import tidak valid' }, { status: 400 })

    const db      = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Import sedang diproses' }, { status: 409 })

    try {
    const txRef   = db.ref(`users/${userId}/transactions`)
    const catSnap = await db.ref(`users/${userId}/categories`).get()

    // Build category name→id map for matching
    const catNameToId: Record<string, string> = {}
    if (catSnap.exists()) {
      Object.values(catSnap.val() as Record<string, { id: string; name: string }>).forEach((c) => {
        catNameToId[c.name.toLowerCase()] = c.id
      })
    }

    const now     = new Date().toISOString()
    const batch: Record<string, Transaction> = {}
    let imported  = 0
    let skipped   = 0

    // Existing fingerprints + this batch — the same CSV imported twice must
    // not duplicate rows.
    const fpSnap = await db.ref(`users/${userId}/importFingerprints`).get()
    const seenFingerprints = new Set<string>(fpSnap.exists() ? Object.keys(fpSnap.val()) : [])
    const occurrences = new Map<string, number>()
    const fingerprintUpdates: Record<string, string> = {}

    for (const row of rows) {
      if (!isValidDateKey(row.date) || !Number.isFinite(Number(row.amount)) || Number(row.amount) === 0) { skipped++; continue }
      if (row.wallet && !['cash', 'bank', 'ewallet'].includes(row.wallet)) { skipped++; continue }

      const amount = Math.abs(row.amount)
      const wallet = (row.wallet as 'cash' | 'bank' | 'ewallet') || 'bank'
      if (typeof row.rawAmount === 'string') {
        const oldAmount = legacyParsedAmount(row.rawAmount)
        if (oldAmount > 0 && oldAmount !== amount) {
          const oldFingerprint = createHash('sha256').update(`${row.date}|${row.description}|${oldAmount}|${wallet}`).digest('hex').slice(0, 24)
          if (seenFingerprints.has(oldFingerprint)) {
            const oldTx = await db.ref(`users/${userId}/transactions/${String(fpSnap.val()[oldFingerprint])}`).get()
            if (oldTx.exists() && (!row.type || oldTx.val().type === row.type)) {
              return NextResponse.json({ success: false, code: 'LEGACY_AMOUNT_CONFLICT',
                error: 'Nominal CSV ini berbeda dari hasil import lama. Tidak ada transaksi ditambahkan; rekonsiliasi catatan lama terlebih dahulu.' }, { status: 409 })
            }
          }
        }
      }
      const baseFingerprint = importFingerprint(row, amount, wallet)
      const occurrence = (occurrences.get(baseFingerprint) || 0) + 1
      occurrences.set(baseFingerprint, occurrence)
      // Equal rows can be real separate purchases; dedupe only the same occurrence on reimport.
      const fingerprint = `${baseFingerprint}_${occurrence}`
      const legacyFingerprint = createHash('sha256').update(`${row.date}|${row.description}|${amount}|${wallet}`).digest('hex').slice(0, 24)
      if (occurrence === 1 && seenFingerprints.has(legacyFingerprint)) {
        const oldId = String(fpSnap.val()[legacyFingerprint])
        const oldTx = await db.ref(`users/${userId}/transactions/${oldId}`).get()
        if (oldTx.exists() && (!row.type || oldTx.val().type === row.type)) { skipped++; continue }
      }
      if (seenFingerprints.has(fingerprint)) { skipped++; continue }
      seenFingerprints.add(fingerprint)

      const smart = row.type
        ? { category: row.category || 'Lainnya', type: row.type, confidence: 'high' as const }
        : smartCategorize(row.description, row.amount)

      const catId = catNameToId[smart.category.toLowerCase()] || 'imported'
      if (hasCreditCardPaymentMarker({ categoryId: catId }))
        return NextResponse.json({ success: false, error: 'Pembayaran kartu harus dicatat lewat fitur pembayaran kartu' }, { status: 400 })

      const key  = txRef.push().key!

      batch[key] = {
        id:           key,
        userId,
        type:         smart.type,
        amount,
        categoryId:   catId,
        categoryName: smart.category,
        categoryIcon: '📦',
        description:  row.description || '',
        date:         row.date,
        wallet,
        tags:         ['imported'],
        createdAt:    now,
        updatedAt:    now,
      }
      fingerprintUpdates[`users/${userId}/importFingerprints/${fingerprint}`] = key
      imported++
    }

    const logRef = db.ref(`users/${userId}/importLogs`).push()
    const log: ImportLog = {
      id: logRef.key!, userId,
      fileName: fileName || 'unknown.csv',
      totalRows: rows.length, imported, skipped,
      createdAt: now,
    }
    await db.ref().update({
      ...Object.fromEntries(Object.entries(batch).map(([id, tx]) => [`users/${userId}/transactions/${id}`, tx])),
      ...fingerprintUpdates,
      [`users/${userId}/importLogs/${logRef.key}`]: log,
    })

    return NextResponse.json({ success: true, data: { imported, skipped, logId: log.id } })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

// GET /api/import — fetch import history
export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const db   = getAdminDatabase()
    const snap = await db.ref(`users/${userId}/importLogs`).get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })

    const logs: ImportLog[] = Object.values(snap.val())
    logs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    return NextResponse.json({ success: true, data: logs.slice(0, 20) })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
