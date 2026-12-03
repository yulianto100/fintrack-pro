import { NextResponse } from 'next/server'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { persistNotificationOnce } from '@/lib/notifications-store'
import { advanceDateKey, type PeriodFrequency, todayDateKey } from '@/lib/date-key'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import { isExpenseForWalletBalance } from '@/lib/transaction-rules'
import { isDatabaseKey } from '@/lib/firebase-key'
import { safeNum } from '@/lib/safe-num'
import type { RecurringTransaction, Transaction } from '@/types'

const FREQUENCIES = new Set<PeriodFrequency>(['daily', 'weekly', 'monthly', 'yearly'])
const VALID_TYPES = new Set(['income', 'expense'])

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

    // Day keys follow the WIB calendar (UTC+7), matching how nextRunDate is written.
    const today = todayDateKey()
    let processed = 0

    const users = usersSnap.val() as Record<string, Record<string, unknown>>
    for (const [userId, userData] of Object.entries(users)) {
      try {
        const recurring = (userData as { recurringTransactions?: Record<string, RecurringTransaction> }).recurringTransactions
        if (!recurring) continue

        for (const [recurId, item] of Object.entries(recurring)) {
          try {
            if (!item.isActive) continue
            if (!FREQUENCIES.has(item.frequency as PeriodFrequency)) continue
            if (!VALID_TYPES.has(item.type)) continue
            const amount = Number(item.amount)
            if (!Number.isFinite(amount) || amount <= 0) continue
            if (typeof item.nextRunDate !== 'string' || item.nextRunDate > today) continue

            const runDate = item.nextRunDate
            const runKey = `recur_${recurId}_${item.nextRunDate}`
            const now = new Date().toISOString()
            const nextDate = advanceDateKey(runDate, item.frequency as PeriodFrequency)
            if (item.paymentMethod !== undefined && item.paymentMethod !== 'wallet' && item.paymentMethod !== 'credit_card') continue
            const isCard = item.paymentMethod === 'credit_card'
            if (isCard && (item.type !== 'expense' || !isDatabaseKey(item.creditCardId))) continue
            const openingBalance = !isCard && item.walletAccountId
              ? await ensureOpeningBalance(db, userId, item.wallet, item.walletAccountId)
              : 0
            const tx: Transaction = {
              id: runKey,
              userId,
              type: isCard ? 'credit_expense' : item.type,
              amount,
              categoryId: item.categoryId,
              categoryName: item.categoryName,
              categoryIcon: item.categoryIcon,
              description: `[Auto] ${item.description}`,
              date: runDate,
              wallet: item.wallet,
              ...(item.walletAccountId && { walletAccountId: item.walletAccountId }),
              ...(isCard && {
                paymentMethod: 'credit_card' as const,
                creditCardId: item.creditCardId,
                ...(item.creditCardName && { creditCardName: item.creditCardName }),
              }),
              tags: ['recurring'],
              createdAt: now,
              updatedAt: now,
            }

            const userRef = db.ref(`users/${userId}`)
            const execution = await userRef.transaction((current) => {
              // The optimistic pass always sees null; aborting there would stop
              // the transaction before it ever reads the server value.
              if (current === null) return current
              const schedule = current?.recurringTransactions?.[recurId]
              if (!schedule || !schedule.isActive || schedule.nextRunDate !== runDate) return undefined
              if (['type', 'amount', 'wallet', 'walletAccountId', 'paymentMethod', 'creditCardId', 'creditCardName', 'categoryId', 'categoryName', 'categoryIcon', 'description', 'frequency']
                .some(field => (schedule[field] ?? null) !== (item[field as keyof RecurringTransaction] ?? null))) return undefined
              if (current.transactions?.[runKey]) return undefined
              const financialLocks = Object.values(current.locks?.financial || {}) as Array<{ expiresAt?: number }>
              if (financialLocks.some((lock) => Number(lock.expiresAt || 0) > Date.now())) return undefined
              const transactions = Object.values(current.transactions || {}) as Transaction[]
              if (isExpenseForWalletBalance(tx) && calculateWalletBalance(
                transactions,
                item.wallet,
                item.walletAccountId,
                openingBalance,
              ) < amount) return undefined
              const next: Record<string, unknown> = {
                ...current,
                transactions: { ...(current.transactions || {}), [runKey]: tx },
                recurringTransactions: {
                  ...(current.recurringTransactions || {}),
                  [recurId]: { ...schedule, nextRunDate: nextDate, updatedAt: now },
                },
              }
              if (isCard) {
                const cardId = item.creditCardId!
                const card = current.creditCards?.[cardId]
                if (!card || safeNum(card.used) + amount > safeNum(card.limit)) return undefined
                next.creditCards = {
                  ...(current.creditCards || {}),
                  [cardId]: { ...card, used: safeNum(card.used) + amount, updatedAt: now },
                }
              }
              return next
            })
            if (!execution.committed) continue

            try {
              await persistNotificationOnce(userId, `recurring_${recurId}_${item.nextRunDate}`, {
                type: 'recurring_run',
                title: 'Transaksi berulang dijalankan',
                message: `${item.description} • Rp ${amount.toLocaleString('id-ID')}`,
                icon: '🔁',
                link: `/transactions?focus=${runKey}`,
              })
            } catch (err) {
              console.warn('[recurring notification persist]', err)
            }

            processed++
          } catch (err) {
            console.warn(`[cron/recurring] user=${userId} item=${recurId}`, err)
          }
        }
      } catch (err) {
        console.warn(`[cron/recurring] user=${userId}`, err)
      }
    }

    return NextResponse.json({ success: true, processed })
  } catch (err) {
    console.error('Cron recurring error:', err)
    return NextResponse.json({ success: false, error: 'Server error' }, { status: 500 })
  }
}
