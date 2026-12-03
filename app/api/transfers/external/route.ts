import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { isDatabaseKey } from '@/lib/firebase-key'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import type { Transaction, WalletType } from '@/types'
import { isValidDateKey } from '@/lib/utils'
import { todayDateKey } from '@/lib/date-key'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

/**
 * POST /api/transfers/external
 * Transfer money from current user's wallet to another user's wallet.
 * - Checks sender has sufficient balance before proceeding
 * - Records expense tx for sender
 * - Records income tx for receiver
 */
export async function POST(request: Request) {
  const senderId = await getUserId()
  if (!senderId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json()
    const {
      amount,
      requestId,
      fromWallet,
      fromWalletAccountId,
      toUserId,
      toUserName,
      toWalletAccountId,
      toWalletType,
      date,
      description,
    } = body

    if (!isDatabaseKey(toUserId) || !isDatabaseKey(toWalletAccountId) ||
        (fromWalletAccountId != null && fromWalletAccountId !== '' && !isDatabaseKey(fromWalletAccountId)))
      return NextResponse.json({ success: false, error: 'ID tujuan atau sumber tidak valid' }, { status: 400 })
    if (description !== undefined && (typeof description !== 'string' || description.length > 2000))
      return NextResponse.json({ success: false, error: 'Deskripsi harus teks maksimal 2000 karakter' }, { status: 400 })
    if (!amount || Number(amount) <= 0)
      return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
    if (!fromWallet)
      return NextResponse.json({ success: false, error: 'Pilih wallet asal' }, { status: 400 })
    if (!toUserId || !toUserName || toUserId === senderId)
      return NextResponse.json({ success: false, error: 'User tujuan tidak valid' }, { status: 400 })
    if (!toWalletAccountId)
      return NextResponse.json({ success: false, error: 'Pilih akun tujuan penerima' }, { status: 400 })
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId))
      return NextResponse.json({ success: false, error: 'Request transfer tidak valid' }, { status: 400 })
    if (date !== undefined && !isValidDateKey(date))
      return NextResponse.json({ success: false, error: 'Tanggal tidak valid' }, { status: 400 })

    const db = getAdminDatabase()
    const amt = Number(amount)
    if (!Number.isFinite(amt) || amt <= 0)
      return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
    if (!['cash', 'bank', 'ewallet'].includes(fromWallet))
      return NextResponse.json({ success: false, error: 'Wallet asal tidak valid' }, { status: 400 })

    const [receiverUserSnap, receiverAcctSnap, senderAcctSnap, senderAuthSnap] = await Promise.all([
      db.ref(`users/${toUserId}`).get(),
      db.ref(`users/${toUserId}/walletAccounts/${toWalletAccountId}`).get(),
      fromWalletAccountId
        ? db.ref(`users/${senderId}/walletAccounts/${fromWalletAccountId}`).get()
        : Promise.resolve(null),
      db.ref(`users/${senderId}/auth`).get(),
    ])
    if (!receiverUserSnap.exists() || !receiverAcctSnap.exists())
      return NextResponse.json({ success: false, error: 'Akun tujuan penerima tidak valid' }, { status: 400 })

    const receiverAccount = receiverAcctSnap.val() as { type?: string; name?: string }
    if (!receiverAccount.type || !['cash', 'bank', 'ewallet'].includes(receiverAccount.type))
      return NextResponse.json({ success: false, error: 'Tipe akun tujuan tidak valid' }, { status: 400 })
    if (receiverAccount.type !== (toWalletType || receiverAccount.type))
      return NextResponse.json({ success: false, error: 'Tipe akun tujuan tidak valid' }, { status: 400 })
    if (fromWalletAccountId) {
      if (!senderAcctSnap?.exists())
        return NextResponse.json({ success: false, error: 'Akun sumber tidak valid' }, { status: 400 })
      const senderAccount = senderAcctSnap.val() as { type?: string }
      if (senderAccount.type !== fromWallet)
        return NextResponse.json({ success: false, error: 'Wallet sumber tidak sesuai akun' }, { status: 400 })
    }

    const receiverProfileSnap = await db.ref(`users/${toUserId}/profile`).get()
    const receiverAuthSnap = await db.ref(`users/${toUserId}/auth`).get()
    const receiverAuth = receiverAuthSnap.exists() ? receiverAuthSnap.val() as { username?: string } : {}
    const receiverProfile = receiverProfileSnap.exists() ? receiverProfileSnap.val() as { name?: string } : {}
    const receiverUsername = receiverAuth.username || receiverProfile.name || toUserId
    const senderAuth = senderAuthSnap?.exists() ? senderAuthSnap.val() as { username?: string } : {}
    const senderUsername = senderAuth.username || senderId

    // Serialize transfers from the same source. Transaction records remain the source of truth;
    // no balance is deducted before both transaction records can be written atomically.
    const requestRef = db.ref(`users/${senderId}/financialRequests/external-transfer/${requestId}`)
    const requestClaim = await requestRef.transaction((current) => {
      if (current?.status === 'completed') return undefined
      if (current?.status === 'processing' && Date.now() - Number(current.createdAt || 0) < 120_000) return undefined
      return { status: 'processing', createdAt: Date.now() }
    })
    if (!requestClaim.committed) {
      const existing = requestClaim.snapshot.val() as { status?: string; response?: unknown } | null
      if (existing?.status === 'completed' && existing.response)
        return NextResponse.json(existing.response, { status: 201 })
      return NextResponse.json({ success: false, error: 'Transfer sedang diproses' }, { status: 409 })
    }

    const releases: Array<() => Promise<void>> = []
    for (const userId of [senderId, toUserId].sort()) {
      const release = await acquireFinancialLocks(db, userId, ['ledger'])
      if (!release) {
        await Promise.allSettled(releases.map((unlock) => unlock()))
        await requestRef.remove().catch(() => {})
        return NextResponse.json({ success: false, error: 'Transfer sedang diproses, coba lagi.' }, { status: 409 })
      }
      releases.push(release)
    }

    try {
      const senderOpeningBalance = fromWalletAccountId
        ? await ensureOpeningBalance(db, senderId, fromWallet as WalletType, fromWalletAccountId)
        : 0
      await ensureOpeningBalance(db, toUserId, receiverAccount.type as WalletType, toWalletAccountId)
      const txSnap = await db.ref(`users/${senderId}/transactions`).get()
      const transactions: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
      const currentBalance = calculateWalletBalance(
        transactions,
        fromWallet,
        fromWalletAccountId,
        senderOpeningBalance,
      )
      if (currentBalance < amt) {
        await requestRef.remove().catch(() => {})
        return NextResponse.json({
          success: false,
          error: `Saldo tidak cukup. Saldo tersedia: Rp ${currentBalance.toLocaleString('id-ID')}`,
          currentBalance,
        }, { status: 400 })
      }

      const now = new Date().toISOString()
      const transferKey = `external_${createHash('sha256').update(`${senderId}\0${requestId}`).digest('hex').slice(0, 40)}`
      const senderIdKey = `${transferKey}_out`
      const receiverIdKey = `${transferKey}_in`
      const senderTx: Transaction & { isExternalTransfer?: boolean; toUserId?: string; toUserName?: string } = {
        id: senderIdKey, userId: senderId, type: 'expense', amount: amt,
        categoryId: 'transfer', categoryName: 'Transfer', categoryIcon: '🔄',
        description: description || `Transfer ke @${receiverUsername}`,
        date: date || todayDateKey(), wallet: fromWallet,
        ...(fromWalletAccountId && { walletAccountId: fromWalletAccountId }),
        tags: ['external-transfer'], isExternalTransfer: true, toUserId,
        toUserName: receiverUsername, createdAt: now, updatedAt: now,
      }
      const receiverTx: Transaction & { isExternalTransfer?: boolean; fromUserId?: string; fromUserName?: string } = {
        id: receiverIdKey, userId: toUserId, type: 'income', amount: amt,
        categoryId: 'transfer', categoryName: 'Transfer', categoryIcon: '🔄',
        description: description || `Transfer dari @${senderUsername}`,
        date: date || todayDateKey(), wallet: receiverAccount.type as WalletType,
        walletAccountId: toWalletAccountId, tags: ['external-transfer'],
        isExternalTransfer: true, fromUserId: senderId, fromUserName: senderUsername,
        createdAt: now, updatedAt: now,
      }
      await db.ref().update({
        [`users/${senderId}/transactions/${senderIdKey}`]: senderTx,
        [`users/${toUserId}/transactions/${receiverIdKey}`]: receiverTx,
        [`users/${senderId}/financialRequests/external-transfer/${requestId}`]: {
          status: 'completed',
          response: { success: true, data: { senderTx, currentBalance, newBalance: currentBalance - amt } },
          completedAt: Date.now(),
        },
      })

      return NextResponse.json({ success: true, data: { senderTx, currentBalance, newBalance: currentBalance - amt } }, { status: 201 })
    } catch (error) {
      throw error
    } finally {
      await Promise.allSettled(releases.reverse().map((unlock) => unlock()))
    }
  } catch (err) {
    console.error('[POST /api/transfers/external]', err)
    return NextResponse.json({ success: false, error: 'Gagal memproses transfer' }, { status: 500 })
  }
}
