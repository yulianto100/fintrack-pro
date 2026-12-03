import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import type { RecurringTransaction, RecurringFrequency } from '@/types'
import { todayDateKey, advanceDateKey } from '@/lib/date-key'

const FREQUENCIES = new Set<RecurringFrequency>(['daily', 'weekly', 'monthly'])
const TYPES = new Set(['income', 'expense'])

function nextRunDate(frequency: RecurringFrequency, from: Date = new Date()): string {
  return advanceDateKey(todayDateKey(from.getTime()), frequency)
}

// GET — list all recurring transactions for the user
export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const db = getAdminDatabase()
    const ref = db.ref(`users/${session.user.id}/recurringTransactions`)
    const snap = await ref.get()
    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })

    const data = snap.val() as Record<string, RecurringTransaction>
    const list = Object.entries(data).map(([id, item]) => ({ ...item, id }))
    list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())

    return NextResponse.json({ success: true, data: list })
  } catch (err) {
    console.error('GET recurring error:', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}

// POST — create a new recurring transaction
export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await req.json()
    const { type, amount, categoryId, categoryName, categoryIcon, wallet, walletAccountId, description, frequency, requestId } = body
    const isCreditCard = body.paymentMethod === 'credit_card'
    if (body.paymentMethod !== undefined && body.paymentMethod !== 'wallet' && body.paymentMethod !== 'credit_card')
      return NextResponse.json({ success: false, error: 'Metode pembayaran tidak valid' }, { status: 400 })
    if (!isDatabaseKey(categoryId) || (walletAccountId != null && walletAccountId !== '' && !isDatabaseKey(walletAccountId)) ||
        (isCreditCard && !isDatabaseKey(body.creditCardId)))
      return NextResponse.json({ success: false, error: 'ID relasi tidak valid' }, { status: 400 })

    if (!type || amount === undefined || !categoryId || !wallet || !description || !frequency) {
      return NextResponse.json({ success: false, error: 'Missing required fields' }, { status: 400 })
    }
    if (!TYPES.has(type))
      return NextResponse.json({ success: false, error: 'Tipe harus income atau expense' }, { status: 400 })
    if (!FREQUENCIES.has(frequency))
      return NextResponse.json({ success: false, error: 'Frekuensi tidak valid' }, { status: 400 })
    const amt = Number(amount)
    if (!Number.isFinite(amt) || amt <= 0)
      return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
    if (isCreditCard && type !== 'expense')
      return NextResponse.json({ success: false, error: 'Kartu kredit hanya untuk pengeluaran' }, { status: 400 })

    const db = getAdminDatabase()
    if (isCreditCard) {
      const cardSnap = await db.ref(`users/${session.user.id}/creditCards/${body.creditCardId}`).get()
      if (!cardSnap.exists())
        return NextResponse.json({ success: false, error: 'Kartu kredit tidak ditemukan' }, { status: 400 })
    }
    const recRef = db.ref(`users/${session.user.id}/recurringTransactions`)
    // Replay-safe: a retry of the same intent (requestId) returns the stored schedule.
    const recKey = requestId
      ? `rec_${createHash('sha256').update(`${session.user.id}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (recKey) {
      const priorSnap = await recRef.child(recKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: { ...(priorSnap.val() as Record<string, unknown>), id: recKey } }, { status: 201 })
    }
    const ref = recKey ? recRef.child(recKey) : recRef.push()

    const now = new Date().toISOString()
    const item: Omit<RecurringTransaction, 'id'> = {
      userId: session.user.id,
      type, amount: amt, categoryId, categoryName, categoryIcon,
      wallet, walletAccountId: walletAccountId || null,
      ...(isCreditCard && {
        paymentMethod: 'credit_card' as const,
        creditCardId: body.creditCardId as string,
        ...(typeof body.creditCardName === 'string' && { creditCardName: body.creditCardName }),
      }),
      description, frequency, isActive: true,
      nextRunDate: nextRunDate(frequency as RecurringFrequency),
      createdAt: now, updatedAt: now,
    }

    await ref.set(item)
    return NextResponse.json({ success: true, data: { ...item, id: ref.key } }, { status: 201 })
  } catch (err) {
    console.error('POST recurring error:', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
