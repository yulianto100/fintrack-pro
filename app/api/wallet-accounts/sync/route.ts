import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { calculateWalletBalance, inferOpeningBalance } from '@/lib/wallet-balance'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import type { Transaction, WalletAccount } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}


/**
 * POST /api/wallet-accounts/sync
 * Recomputes balances for all wallet accounts from transaction history.
 * Called after transactions are added/edited to keep account balances accurate.
 * Result is cached for 15s to avoid redundant recomputation.
 */
export async function POST() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })


  try {
    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Sinkronisasi sedang diproses' }, { status: 409 })

    try {
      const [txSnap, accountSnap] = await Promise.all([
        db.ref(`users/${userId}/transactions`).get(),
        db.ref(`users/${userId}/walletAccounts`).get(),
      ])

    if (!accountSnap.exists()) return NextResponse.json({ success: true, data: {} })

    const accounts: Record<string, WalletAccount> = accountSnap.val()
    const balances: Record<string, number> = {}
    const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
    const updates: Record<string, number> = {}
    for (const [id, account] of Object.entries(accounts)) {
      const openingBalance = inferOpeningBalance(transactions, account.type, id, account)
      const balance = calculateWalletBalance(transactions, account.type, id, openingBalance)
      balances[id] = balance
      updates[`users/${userId}/walletAccounts/${id}/openingBalance`] = openingBalance
      updates[`users/${userId}/walletAccounts/${id}/balance`] = balance
    }

    if (Object.keys(updates).length > 0) await db.ref().update(updates)

      return NextResponse.json({ success: true, data: balances })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[POST /api/wallet-accounts/sync]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

/**
 * GET /api/wallet-accounts/sync
 * Returns current computed balances without writing to DB (read-only preview).
 */
export async function GET() {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const db = getAdminDatabase()
    const [txSnap, accountSnap] = await Promise.all([
      db.ref(`users/${userId}/transactions`).get(),
      db.ref(`users/${userId}/walletAccounts`).get(),
    ])

    if (!accountSnap.exists()) return NextResponse.json({ success: true, data: {} })

    const accounts: Record<string, WalletAccount> = accountSnap.val()
    const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []

    // Annotate with account names
    const result = Object.entries(accounts).map(([id, acc]) => ({
      id,
      name: acc.name,
      type: acc.type,
      openingBalance: inferOpeningBalance(transactions, acc.type, id, acc),
      balance: calculateWalletBalance(
        transactions,
        acc.type,
        id,
        inferOpeningBalance(transactions, acc.type, id, acc),
      ),
    }))

    return NextResponse.json({ success: true, data: result })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
