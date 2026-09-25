import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { calculateWalletBalance, inferOpeningBalance } from '@/lib/wallet-balance'
import type { Transaction, WalletAccount } from '@/types'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

// GET /api/wallet-accounts?type=bank|ewallet
export async function GET(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(request.url)
  const type = searchParams.get('type') // optional filter

  try {
    const db   = getAdminDatabase()
    const [snap, txSnap] = await Promise.all([
      db.ref(`users/${userId}/walletAccounts`).get(),
      db.ref(`users/${userId}/transactions`).get(),
    ])

    if (!snap.exists()) return NextResponse.json({ success: true, data: [] })

    const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
    let accounts: WalletAccount[] = Object.values(snap.val() as Record<string, WalletAccount>).map((account) => {
      const openingBalance = inferOpeningBalance(transactions, account.type, account.id, account)
      return {
        ...account,
        openingBalance,
        balance: calculateWalletBalance(transactions, account.type, account.id, openingBalance),
      }
    })
    if (type) accounts = accounts.filter((a) => a.type === type)
    accounts.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

    return NextResponse.json({ success: true, data: accounts })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

// POST /api/wallet-accounts
export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json()
    const { type, name, balance, requestId } = body

    if (!type || !['bank', 'ewallet'].includes(type))
      return NextResponse.json({ success: false, error: 'Tipe akun tidak valid (bank/ewallet)' }, { status: 400 })
    if (!name?.trim())
      return NextResponse.json({ success: false, error: 'Nama akun wajib diisi' }, { status: 400 })

    const db     = getAdminDatabase()
    const ref    = db.ref(`users/${userId}/walletAccounts`)
    // Replay-safe: a retry of the same intent (requestId) returns the stored account.
    const accKey = requestId
      ? `wac_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (accKey) {
      const priorSnap = await ref.child(accKey).get()
      if (priorSnap.exists())
        return NextResponse.json({ success: true, data: priorSnap.val() }, { status: 201 })
    }
    const newRef = accKey ? ref.child(accKey) : ref.push()
    const now    = new Date().toISOString()

    const openingBalance = Number.isFinite(Number(balance)) ? Number(balance) : 0
    const account: WalletAccount = {
      id:        newRef.key!,
      userId,
      type,
      name:      name.trim(),
      balance:   openingBalance,
      openingBalance,
      createdAt: now,
      updatedAt: now,
    }

    await newRef.set(account)
    return NextResponse.json({ success: true, data: account }, { status: 201 })
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
