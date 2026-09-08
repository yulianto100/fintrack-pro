import { NextResponse } from 'next/server'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { persistNotificationOnce } from '@/lib/notifications-store'
import { advanceDateKey } from '@/lib/date-key'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import { isExpenseForWalletBalance } from '@/lib/transaction-rules'
import type { RecurringTransaction, RecurringFrequency, Transaction } from '@/types'

// Cron endpoint — called by Vercel cron or external scheduler
// Processes all due recurring transactions and inserts them
export async function GET(req: Request) {
  // Simple auth: check cron secret
  const authHeader = req.headers.get('authorization')
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const db = getAdminDatabase()
    const usersRef = db.ref('users')
    const usersSnap = await usersRef.get()
    if (!usersSnap.exists()) return NextResponse.json({ success: true, processed: 0 })

    const today = new Date().toISOString().split('T')[0]
    let processed = 0

    const users = usersSnap.val() as Record<string, Record<string, unknown>>
    for (const [userId, userData] of Object.entries(users)) {
      const recurring = (userData as { recurringTransactions?: Record<string, RecurringTransaction> }).recurringTransactions
      if (!recurring) continue

      for (const [recurId, item] of Object.entries(recurring)) {
        if (!item.isActive) continue
        if (item.nextRunDate > today) continue

        const runDate = item.nextRunDate
        const runKey = `recur_${recurId}_${item.nextRunDate}`
        const now = new Date().toISOString()
        const nextDate = advanceDateKey(runDate, item.frequency as RecurringFrequency)
        const openingBalance = item.walletAccountId
          ? await ensureOpeningBalance(db, userId, item.wallet, item.walletAccountId)
          : 0
        const tx = {
          id: runKey,
          userId, type: item.type, amount: item.amount,
          categoryId: item.categoryId, categoryName: item.categoryName,
          categoryIcon: item.categoryIcon, description: `[Auto] ${item.description}`,
          date: today, wallet: item.wallet,
          ...(item.walletAccountId && { walletAccountId: item.walletAccountId }),
          tags: ['recurring'], createdAt: now, updatedAt: now,
        }

        const userRef = db.ref(`users/${userId}`)
        const execution = await userRef.transaction((current) => {
          const schedule = current?.recurringTransactions?.[recurId]
          if (!schedule || !schedule.isActive || schedule.nextRunDate !== runDate) return undefined
          if (current.transactions?.[runKey]) return undefined
          const financialLocks = Object.values(current.locks?.financial || {}) as Array<{ expiresAt?: number }>
          if (financialLocks.some((lock) => Number(lock.expiresAt || 0) > Date.now())) return undefined
          const transactions = Object.values(current.transactions || {}) as Transaction[]
          if (isExpenseForWalletBalance(tx) && calculateWalletBalance(
            transactions,
            item.wallet,
            item.walletAccountId,
            openingBalance,
          ) < Number(item.amount || 0)) return undefined
          return {
            ...current,
            transactions: { ...(current.transactions || {}), [runKey]: tx },
            recurringTransactions: {
              ...(current.recurringTransactions || {}),
              [recurId]: { ...schedule, nextRunDate: nextDate, updatedAt: now },
            },
          }
        })
        if (!execution.committed) continue

        try {
          await persistNotificationOnce(userId, `recurring_${recurId}_${item.nextRunDate}`, {
            type: 'recurring_run',
            title: 'Transaksi berulang dijalankan',
            message: `${item.description} • Rp ${Number(item.amount).toLocaleString('id-ID')}`,
            icon: '🔁',
            link: `/transactions?focus=${runKey}`,
          })
        } catch (err) {
          console.warn('[recurring notification persist]', err)
        }

        processed++
      }
    }

    return NextResponse.json({ success: true, processed })
  } catch (err) {
    console.error('Cron recurring error:', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
