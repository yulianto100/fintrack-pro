import { NextResponse } from 'next/server'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { persistNotificationOnce } from '@/lib/notifications-store'
import type { Bill } from '@/types'
import { isValidDateKey } from '@/lib/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function parseDateKey(date: string): Date | null {
  if (!isValidDateKey(date)) return null
  const [year, month, day] = date.split('-').map(Number)
  const parsed = new Date(year, month - 1, day)
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) return null
  return parsed
}

export async function GET(request: Request) {
  const auth = request.headers.get('authorization')
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || auth !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const db = getAdminDatabase()
    const usersSnap = await db.ref('users').get()
    if (!usersSnap.exists()) return NextResponse.json({ success: true, processed: 0 })

    // Day math must follow the WIB calendar (UTC+7), not the server timezone.
    const wibTodayKey = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)
    const todayMs = Date.parse(`${wibTodayKey}T00:00:00Z`)
    let processed = 0

    const users = usersSnap.val() as Record<string, { bills?: Record<string, Bill> }>
    for (const [userId, userData] of Object.entries(users)) {
      try {
        const bills = userData.bills ? Object.values(userData.bills) : []
        for (const bill of bills) {
          try {
            if (bill.isPaid) continue

            const due = parseDateKey(bill.dueDate)
            if (!due) continue
            const days = Math.round((Date.parse(`${bill.dueDate}T00:00:00Z`) - todayMs) / 86400000)
            if (days > 3) continue

            const title = days < 0
              ? `Tagihan ${bill.name} terlewat`
              : days === 0
                ? `Tagihan ${bill.name} jatuh tempo hari ini`
                : `Tagihan ${bill.name} ${days} hari lagi`

            const billId = bill.id
            if (!billId) continue
            const amount = Number(bill.amount)
            await persistNotificationOnce(userId, `bill_${billId}_${days < 0 ? 'overdue' : `d${days}`}`, {
              type: 'bill_due',
              title,
              message: `Rp ${Number.isFinite(amount) ? amount.toLocaleString('id-ID') : '0'}`,
              icon: days < 0 ? '⚠️' : days === 0 ? '🔔' : '📅',
              link: '/goals?tab=bills',
            })
            processed++
          } catch (err) {
            console.warn(`[cron/bills] user=${userId} bill=${bill?.id}`, err)
          }
        }
      } catch (err) {
        console.warn(`[cron/bills] user=${userId}`, err)
      }
    }

    return NextResponse.json({ success: true, processed })
  } catch (err) {
    console.error('[GET /api/cron/bills]', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
