import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { smartCategorize } from '@/lib/csv-parser'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import type { Transaction, ImportLog } from '@/types'
import { isValidDateKey } from '@/lib/utils'

// Deterministic per-row fingerprint: re-importing the same CSV is a no-op
// instead of duplicating every transaction.
function importFingerprint(row: ImportRow, amount: number, wallet: string): string {
  return createHash('sha256')
    .update(`${row.date}|${row.description}|${amount}|${wallet}`)
    .digest('hex')
    .slice(0, 24)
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
    const fingerprintUpdates: Record<string, string> = {}

    for (const row of rows) {
      if (!isValidDateKey(row.date) || !Number.isFinite(Number(row.amount)) || Number(row.amount) === 0) { skipped++; continue }
      if (row.wallet && !['cash', 'bank', 'ewallet'].includes(row.wallet)) { skipped++; continue }

      const amount = Math.abs(row.amount)
      const wallet = (row.wallet as 'cash' | 'bank' | 'ewallet') || 'bank'
      const fingerprint = importFingerprint(row, amount, wallet)
      if (seenFingerprints.has(fingerprint)) { skipped++; continue }
      seenFingerprints.add(fingerprint)

      const smart = row.type
        ? { category: row.category || 'Lainnya', type: row.type, confidence: 'high' as const }
        : smartCategorize(row.description, row.amount)

      const catId = catNameToId[smart.category.toLowerCase()] || 'imported'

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
