import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import type { RecurringFrequency } from '@/types'
import { isValidDateKey } from '@/lib/utils'

const FREQUENCIES = new Set<RecurringFrequency>(['daily', 'weekly', 'monthly'])
const TYPES = new Set(['income', 'expense'])

// PATCH — toggle active or update
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = await req.json()
    if ([body.walletAccountId, body.categoryId].some((id) => id != null && id !== '' && !isDatabaseKey(id)))
      return NextResponse.json({ success: false, error: 'ID relasi tidak valid' }, { status: 400 })
    const db = getAdminDatabase()
    const ref = db.ref(`users/${session.user.id}/recurringTransactions/${(await params).id}`)
    const snap = await ref.get()
    if (!snap.exists()) return NextResponse.json({ success: false, error: 'Not found' }, { status: 404 })

    // Whitelist mutable fields — never spread the raw body into the record.
    const updates: Record<string, unknown> = {}
    if (typeof body.isActive === 'boolean') updates.isActive = body.isActive
    if (typeof body.description === 'string' && body.description.trim()) updates.description = body.description.trim()
    if (body.amount !== undefined) {
      const amt = Number(body.amount)
      if (!Number.isFinite(amt) || amt <= 0)
        return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
      updates.amount = amt
    }
    if (body.type !== undefined) {
      if (!TYPES.has(body.type))
        return NextResponse.json({ success: false, error: 'Tipe tidak valid' }, { status: 400 })
      updates.type = body.type
    }
    if (body.frequency !== undefined) {
      if (!FREQUENCIES.has(body.frequency))
        return NextResponse.json({ success: false, error: 'Frekuensi tidak valid' }, { status: 400 })
      updates.frequency = body.frequency
    }
    if (body.nextRunDate !== undefined) {
      if (!isValidDateKey(body.nextRunDate))
        return NextResponse.json({ success: false, error: 'Tanggal tidak valid' }, { status: 400 })
      updates.nextRunDate = body.nextRunDate
    }
    if (typeof body.wallet === 'string' && ['cash', 'bank', 'ewallet'].includes(body.wallet)) updates.wallet = body.wallet
    if (typeof body.walletAccountId === 'string') updates.walletAccountId = body.walletAccountId || null
    if (typeof body.categoryId === 'string' && body.categoryId) updates.categoryId = body.categoryId
    if (typeof body.categoryName === 'string') updates.categoryName = body.categoryName
    if (typeof body.categoryIcon === 'string') updates.categoryIcon = body.categoryIcon

    if (Object.keys(updates).length === 0)
      return NextResponse.json({ success: false, error: 'Tidak ada perubahan valid' }, { status: 400 })

    await ref.update({ ...updates, updatedAt: new Date().toISOString() })
    return NextResponse.json({ success: true })
  } catch (err) {
    console.error('PATCH recurring error:', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}

// DELETE — remove recurring transaction
export async function DELETE(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db = getAdminDatabase()
    await db.ref(`users/${session.user.id}/recurringTransactions/${(await params).id}`).remove()
    return NextResponse.json({ success: true })
  } catch (err) {
    console.error('DELETE recurring error:', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
