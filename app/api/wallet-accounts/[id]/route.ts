import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance } from '@/lib/wallet-balance'
import type { Transaction, WalletType } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

// PATCH /api/wallet-accounts/[id]
// Supports rename and/or balance repair. Setting a balance re-anchors
// openingBalance so the computed balance (openingBalance + ledger delta)
// equals the requested value — the stored `balance` field alone is derived.
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { id } = await params
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    const body   = await request.json()
    const { name, balance } = body

    const hasName    = typeof name === 'string' && name.trim().length > 0
    const hasBalance = balance !== undefined
    if (!hasName && !hasBalance)
      return NextResponse.json({ success: false, error: 'Nama akun atau saldo wajib diisi' }, { status: 400 })

    const db = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Akun sedang diproses' }, { status: 409 })

    try {
      const updates: Record<string, unknown> = { updatedAt: new Date().toISOString() }
      if (hasName) updates.name = name.trim()

      if (hasBalance) {
        const bal = Number(balance)
        if (!Number.isFinite(bal) || bal < 0)
          return NextResponse.json({ success: false, error: 'Saldo tidak valid' }, { status: 400 })

        const [accSnap, txSnap] = await Promise.all([
          db.ref(`users/${userId}/walletAccounts/${id}`).get(),
          db.ref(`users/${userId}/transactions`).get(),
        ])
        if (!accSnap.exists())
          return NextResponse.json({ success: false, error: 'Akun tidak ditemukan' }, { status: 404 })

        const account = accSnap.val() as { type: WalletType }
        const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
        const delta = calculateWalletBalance(transactions, account.type, id)
        updates.openingBalance = bal - delta
        updates.balance        = bal
      }

      await db.ref(`users/${userId}/walletAccounts/${id}`).update(updates)
      return NextResponse.json({ success: true })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

// DELETE /api/wallet-accounts/[id]
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { id } = await params
    if (!isDatabaseKey(id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })
    const db     = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock) return NextResponse.json({ success: false, error: 'Akun sedang diproses' }, { status: 409 })

    try {

    // ── Guard: block delete if account has linked transactions ──
    const txSnap = await db.ref(`users/${userId}/transactions`).get()
    if (txSnap.exists()) {
      const transactions: Transaction[] = Object.values(txSnap.val())

      // Only explicit account IDs are authoritative. Generic `wallet` values
      // (bank/ewallet) cannot identify which named account was used.
      const linkedTx = transactions.filter(
        (tx) => tx.walletAccountId === id || tx.toWalletAccountId === id
      )

      if (linkedTx.length > 0) {
        const accSnap = await db.ref(`users/${userId}/walletAccounts/${id}`).get()
        const accName = accSnap.exists() ? accSnap.val().name : 'Akun ini'

        return NextResponse.json({
          success: false,
          code:    'HAS_TRANSACTIONS',
          error:   `${accName} tidak bisa dihapus karena memiliki ${linkedTx.length} transaksi terkait. Hapus atau pindahkan transaksi tersebut terlebih dahulu.`,
          count:   linkedTx.length,
        }, { status: 409 })
      }
    }

    await db.ref(`users/${userId}/walletAccounts/${id}`).remove()
    return NextResponse.json({ success: true })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
