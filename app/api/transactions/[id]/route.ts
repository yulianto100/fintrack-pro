import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase, getAdminStorageBucket } from '@/lib/firebase-admin'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { availableBalanceForEdit, inferOpeningBalance } from '@/lib/wallet-balance'
import type { Transaction, WalletType } from '@/types'
import { isValidDateKey, safeNum } from '@/lib/utils'
import { isDomainTransaction, isCreditCardPayment, isCreditCardPurchase, hasCreditCardPaymentMarker } from '@/lib/transaction-rules'
import { isDatabaseKey } from '@/lib/firebase-key'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined' || id === 'null') return null
    return id
  } catch { return null }
}

async function deleteTransactionAttachment(userId: string, transactionId: string, tx: Transaction) {
  if (!tx.attachmentPath || !tx.attachmentPath.startsWith(`users/${userId}/transactions/${transactionId}/`)) return

  try {
    const bucket = getAdminStorageBucket()
    await bucket.file(tx.attachmentPath).delete({ ignoreNotFound: true })
  } catch {
    // Attachment cleanup is non-fatal; the transaction delete should still finish.
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const body = await request.json()
    if (body.paymentMethod !== undefined && body.paymentMethod !== 'wallet' && body.paymentMethod !== 'credit_card')
      return NextResponse.json({ success: false, error: 'Metode pembayaran tidak valid' }, { status: 400 })
    if ([body.walletAccountId, body.toWalletAccountId, body.creditCardId, body.categoryId].some((id) => id != null && id !== '' && !isDatabaseKey(id)))
      return NextResponse.json({ success: false, error: 'ID relasi tidak valid' }, { status: 400 })
    const db   = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
    const ref  = db.ref(`users/${userId}/transactions/${(await params).id}`)

    const snap = await ref.get()
    if (!snap.exists()) return NextResponse.json({ success: false, error: 'Transaksi tidak ditemukan' }, { status: 404 })

    const original: Transaction = snap.val()
    if (original.isExternalTransfer || isDomainTransaction(original)) {
      return NextResponse.json({ success: false, error: 'Ubah atau batalkan transaksi terkait lewat fitur asalnya' }, { status: 409 })
    }

    // ── Resolve effective type ────────────────────────────────────────────────
    // If original was credit_expense OR client sends expense+credit_card,
    // preserve the credit_expense type so it stays excluded from wallet balance.
    // A credit expense stays a card charge unless the client explicitly moves it
    // back to a wallet payment (body.paymentMethod === 'wallet').
    const bodyIsWallet = body.paymentMethod === 'wallet'
    const wasCreditCardPurchase = isCreditCardPurchase(original)
    const isCCPaymentEdit = isCreditCardPayment(original)
    const requestedType = body.type ?? (wasCreditCardPurchase ? 'expense' : original.type)
    const effectiveMethod = body.paymentMethod ?? (wasCreditCardPurchase ? 'credit_card' : original.paymentMethod || 'wallet')
    if (body.type !== undefined && !['income', 'expense', 'transfer', 'credit_expense'].includes(body.type))
      return NextResponse.json({ success: false, error: 'Tipe transaksi tidak valid' }, { status: 400 })
    if (isCCPaymentEdit) {
      if ((body.type !== undefined && body.type !== 'transfer') || (body.paymentMethod !== undefined && body.paymentMethod !== 'wallet') ||
          body.toWallet || body.toWalletAccountId || (body.creditCardId !== undefined && !body.creditCardId))
        return NextResponse.json({ success: false, error: 'Pembayaran kartu harus tetap transfer dari wallet ke kartu' }, { status: 400 })
    } else if (hasCreditCardPaymentMarker(body) || (body.type === 'credit_expense' && !wasCreditCardPurchase) ||
        (effectiveMethod === 'credit_card' && requestedType !== 'expense' && !(wasCreditCardPurchase && requestedType === 'credit_expense'))) {
      return NextResponse.json({ success: false, error: 'Jenis atau penanda transaksi kartu tidak valid' }, { status: 400 })
    }
    const isCreditCardEdit = !isCCPaymentEdit && effectiveMethod === 'credit_card' &&
      (requestedType === 'expense' || (wasCreditCardPurchase && requestedType === 'credit_expense'))
    if (!isCCPaymentEdit && !isCreditCardEdit && body.creditCardId)
      return NextResponse.json({ success: false, error: 'Kartu kredit hanya untuk pembelian atau pembayaran kartu' }, { status: 400 })
    const resolvedType = isCreditCardEdit ? 'credit_expense' :
      wasCreditCardPurchase && bodyIsWallet ? 'expense' : requestedType

    // ── Build update payload (whitelisted) ────────────────────────────────────
    // A raw `{ ...body }` spread lets a client rewrite userId, id, or
    // isExternalTransfer (which bypasses the transfer-immutability guard
    // below on a later request). Only known mutable fields pass.
    const updatePayload: Record<string, unknown> = { type: resolvedType, updatedAt: new Date().toISOString() }
    if (body.amount !== undefined) {
      const n = Number(body.amount)
      if (!Number.isFinite(n) || n <= 0)
        return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
      updatePayload.amount = n
    }
    if (typeof body.categoryId === 'string') updatePayload.categoryId = body.categoryId
    if (typeof body.description === 'string') updatePayload.description = body.description
    if (body.date !== undefined) {
      if (!isValidDateKey(body.date)) return NextResponse.json({ success: false, error: 'Tanggal tidak valid' }, { status: 400 })
      updatePayload.date = body.date
    }
    if (typeof body.wallet === 'string' && ['cash', 'bank', 'ewallet'].includes(body.wallet)) updatePayload.wallet = body.wallet
    if (typeof body.toWallet === 'string' && ['cash', 'bank', 'ewallet'].includes(body.toWallet)) updatePayload.toWallet = body.toWallet
    if (body.walletAccountId === null || typeof body.walletAccountId === 'string')
      updatePayload.walletAccountId = body.walletAccountId
    if (body.toWalletAccountId === null || typeof body.toWalletAccountId === 'string')
      updatePayload.toWalletAccountId = body.toWalletAccountId
    if (body.paymentMethod === 'wallet' || body.paymentMethod === 'credit_card')
      updatePayload.paymentMethod = body.paymentMethod
    if (body.creditCardId === null || typeof body.creditCardId === 'string')
      updatePayload.creditCardId = body.creditCardId
    if (typeof body.creditCardName === 'string') updatePayload.creditCardName = body.creditCardName

    const effective = { ...original, ...updatePayload }
    if (!isCreditCardEdit) {
      for (const [accountId, wallet] of [[effective.walletAccountId, effective.wallet], [effective.toWalletAccountId, effective.toWallet]]) {
        if (!accountId) continue
        const account = await db.ref(`users/${userId}/walletAccounts/${accountId}`).get()
        if (!account.exists() || account.val().type !== wallet)
          return NextResponse.json({ success: false, error: 'Akun wallet tidak sesuai tipe wallet' }, { status: 400 })
      }
    }

    // ── BALANCE VALIDATION (same contract as POST) ────────────────────────────
    // Editing the amount (or the funding account) can push a wallet negative.
    // POST rejects that with "Saldo tidak cukup", but PATCH skipped the check —
    // an expense of 15rb edited to 100jt silently produced a -91jt balance.
    // Recompute the balance as if the edited row did not exist (it is replaced
    // by the new version) and compare against the new amount.
    const checksBalance =
      (resolvedType === 'expense' || resolvedType === 'transfer') && !isCreditCardEdit
    if (checksBalance) {
      const nextWallet = (typeof updatePayload.wallet === 'string' ? updatePayload.wallet : original.wallet) as WalletType
      const rawAccountId = updatePayload.walletAccountId !== undefined ? updatePayload.walletAccountId : original.walletAccountId
      const nextAccountId = typeof rawAccountId === 'string' && rawAccountId ? rawAccountId : undefined
      const nextAmount = updatePayload.amount !== undefined ? safeNum(updatePayload.amount) : safeNum(original.amount)

      const allSnap = await db.ref(`users/${userId}/transactions`).get()
      const allTx: Transaction[] = allSnap.exists() ? Object.values(allSnap.val() as Record<string, Transaction>) : []

      let opening = 0
      if (nextAccountId) {
        const accSnap = await db.ref(`users/${userId}/walletAccounts/${nextAccountId}`).get()
        if (!accSnap.exists())
          return NextResponse.json({ success: false, error: 'Akun wallet tidak valid' }, { status: 400 })
        const account = accSnap.val() as { type?: string; balance?: number; openingBalance?: number }
        if (account.type !== nextWallet)
          return NextResponse.json({ success: false, error: 'Akun wallet tidak sesuai tipe wallet' }, { status: 400 })
        opening = Number.isFinite(account.openingBalance)
          ? Number(account.openingBalance)
          : inferOpeningBalance(allTx, nextWallet, nextAccountId, account)
      }

      const available = availableBalanceForEdit(allTx, (await params).id, nextWallet, nextAccountId, opening)
      if (available < nextAmount) {
        return NextResponse.json({
          success: false,
          error: `Saldo tidak cukup. Saldo tersedia: Rp ${available.toLocaleString('id-ID')}`,
          currentBalance: available,
        }, { status: 400 })
      }
    }
    if (Array.isArray(body.tags)) updatePayload.tags = body.tags.filter((t: unknown) => typeof t === 'string')

    // Resolve categoryName & categoryIcon when categoryId changes
    if (body.categoryId && body.categoryId !== 'transfer') {
      try {
        const catSnap = await db.ref(`users/${userId}/categories/${body.categoryId}`).get()
        if (catSnap.exists()) {
          const cat = catSnap.val()
          updatePayload.categoryName = cat.name || ''
          updatePayload.categoryIcon = cat.icon || ''
        }
      } catch { /* keep existing values if lookup fails */ }
    } else if (body.categoryId === 'transfer') {
      updatePayload.categoryName = 'Transfer'
      updatePayload.categoryIcon = '🔄'
    }

    // ── Update credit card used amount if amount changed ──────────────────────
    // Only for credit_expense edits where amount actually changed.
    const dbUpdates: Record<string, unknown> = {
      [`users/${userId}/transactions/${(await params).id}`]: { ...original, ...updatePayload },
    }

    if (isCreditCardEdit) {
      const newCreditCardId = body.creditCardId || original.creditCardId
      if (!newCreditCardId)
        return NextResponse.json({ success: false, error: 'Kartu kredit wajib dipilih' }, { status: 400 })
      const targetCard = await db.ref(`users/${userId}/creditCards/${newCreditCardId}`).get()
      if (!targetCard.exists())
        return NextResponse.json({ success: false, error: 'Kartu kredit tidak ditemukan' }, { status: 400 })
      const amount = updatePayload.amount !== undefined ? safeNum(updatePayload.amount) : safeNum(original.amount)
      const previousCharge = wasCreditCardPurchase && original.creditCardId === newCreditCardId ? safeNum(original.amount) : 0
      if (safeNum(targetCard.val().used) - previousCharge + amount > safeNum(targetCard.val().limit))
        return NextResponse.json({ success: false, error: 'Melebihi limit kartu kredit' }, { status: 400 })
      const oldCreditCardId = wasCreditCardPurchase ? original.creditCardId : undefined
      const newAmount       = body.amount !== undefined ? safeNum(body.amount) : safeNum(original.amount)
      const oldAmount       = safeNum(original.amount)

      if (newCreditCardId && (newCreditCardId !== oldCreditCardId || newAmount !== oldAmount)) {
        // If target card changed, refund old card and charge new card
        if (oldCreditCardId && oldCreditCardId !== newCreditCardId) {
          const oldCcSnap = await db.ref(`users/${userId}/creditCards/${oldCreditCardId}`).get()
          if (oldCcSnap.exists()) {
            const oldCc   = oldCcSnap.val()
            const refunded = Math.max(0, safeNum(oldCc.used) - oldAmount)
            dbUpdates[`users/${userId}/creditCards/${oldCreditCardId}/used`]      = refunded
            dbUpdates[`users/${userId}/creditCards/${oldCreditCardId}/updatedAt`] = new Date().toISOString()
          }
          const newCcSnap = await db.ref(`users/${userId}/creditCards/${newCreditCardId}`).get()
          if (newCcSnap.exists()) {
            const newCc    = newCcSnap.val()
            const charged  = safeNum(newCc.used) + newAmount
            dbUpdates[`users/${userId}/creditCards/${newCreditCardId}/used`]      = charged
            dbUpdates[`users/${userId}/creditCards/${newCreditCardId}/updatedAt`] = new Date().toISOString()
          }
        } else {
          // Same card (amount changed) OR card newly attached to this transaction.
          // If the original had no card, the FULL new amount must be charged —
          // a plain delta would be 0 when the amount is unchanged and the card
          // would silently never be charged.
          const amountDelta  = newAmount - oldAmount
          const chargeAmount = oldCreditCardId ? amountDelta : newAmount
          if (chargeAmount !== 0) {
            const ccSnap = await db.ref(`users/${userId}/creditCards/${newCreditCardId}`).get()
            if (ccSnap.exists()) {
              const cc      = ccSnap.val()
              const newUsed = Math.max(0, safeNum(cc.used) + chargeAmount)
              dbUpdates[`users/${userId}/creditCards/${newCreditCardId}/used`]      = newUsed
              dbUpdates[`users/${userId}/creditCards/${newCreditCardId}/updatedAt`] = new Date().toISOString()
            }
          }
        }
      }

      // Also carry over credit card fields from original if not provided in body
      if (!updatePayload.creditCardId && original.creditCardId) {
        updatePayload.creditCardId = original.creditCardId
        if (typeof original.creditCardName === 'string') updatePayload.creditCardName = original.creditCardName
      }
      // Ensure paymentMethod is correct
      updatePayload.paymentMethod = 'credit_card'
    }

    // ── Handle credit card payment (transfer) edits ───────────────────────────
    // When a CC bill payment is edited, the target card may change — update tags accordingly
    if (isCCPaymentEdit) {
      const newCreditCardId = body.creditCardId || original.creditCardId
      const oldCreditCardId = original.creditCardId
      if (!isDatabaseKey(newCreditCardId) || !isDatabaseKey(oldCreditCardId))
        return NextResponse.json({ success: false, error: 'Kartu pembayaran tidak valid' }, { status: 400 })
      const oldCard = await db.ref(`users/${userId}/creditCards/${oldCreditCardId}`).get()
      const targetCard = newCreditCardId === oldCreditCardId ? oldCard : await db.ref(`users/${userId}/creditCards/${newCreditCardId}`).get()
      if (!oldCard.exists() || !targetCard.exists())
        return NextResponse.json({ success: false, error: 'Kartu pembayaran tidak ditemukan' }, { status: 400 })
      const newAmount       = body.amount !== undefined ? safeNum(body.amount) : safeNum(original.amount)
      const oldAmount       = safeNum(original.amount)
      const repayable = safeNum(targetCard.val().used) + (newCreditCardId === oldCreditCardId ? oldAmount : 0)
      if (newAmount > repayable)
        return NextResponse.json({ success: false, error: 'Jumlah melebihi tagihan kartu' }, { status: 400 })
      Object.assign(updatePayload, { type: 'transfer', paymentMethod: 'wallet', categoryId: 'credit_card_payment',
        creditCardId: newCreditCardId, tags: ['credit_card_payment', `cc_${newCreditCardId}`], toWallet: null, toWalletAccountId: null })
      if (targetCard.val().name) updatePayload.creditCardName = targetCard.val().name

      if (oldCreditCardId && oldCreditCardId !== newCreditCardId) {
        // Payment moved to another card: reversing the old payment RESTORES the old
        // card's debt (used += oldAmount); the new card's debt is settled (used -= newAmount).
        const oldCcSnap = await db.ref(`users/${userId}/creditCards/${oldCreditCardId}`).get()
        if (oldCcSnap.exists()) {
          const oldCc = oldCcSnap.val()
          dbUpdates[`users/${userId}/creditCards/${oldCreditCardId}/used`]      = Math.max(0, safeNum(oldCc.used) + oldAmount)
          dbUpdates[`users/${userId}/creditCards/${oldCreditCardId}/updatedAt`] = new Date().toISOString()
        }
        const newCcSnap = await db.ref(`users/${userId}/creditCards/${newCreditCardId}`).get()
        if (newCcSnap.exists()) {
          const newCc = newCcSnap.val()
          dbUpdates[`users/${userId}/creditCards/${newCreditCardId}/used`]      = Math.max(0, safeNum(newCc.used) - newAmount)
          dbUpdates[`users/${userId}/creditCards/${newCreditCardId}/updatedAt`] = new Date().toISOString()
        }
      } else if (oldCreditCardId && newAmount !== oldAmount) {
        // Same card, amount changed: adjust used by delta
        const ccSnap = await db.ref(`users/${userId}/creditCards/${oldCreditCardId}`).get()
        if (ccSnap.exists()) {
          const cc = ccSnap.val()
          // Payment = reduces used. More payment = reduce more; less payment = reduce less.
          const newUsed = Math.max(0, safeNum(cc.used) + (oldAmount - newAmount))
          dbUpdates[`users/${userId}/creditCards/${oldCreditCardId}/used`]      = newUsed
          dbUpdates[`users/${userId}/creditCards/${oldCreditCardId}/updatedAt`] = new Date().toISOString()
        }
      }
    }

    // ── Credit expense moved back to a wallet payment ─────────────────────────
    // The card charge must be reversed and the card linkage cleared, otherwise
    // the card keeps a debt for an expense that is no longer on the card.
    if (wasCreditCardPurchase && bodyIsWallet) {
      updatePayload.type          = 'expense'
      updatePayload.paymentMethod = 'wallet'
      updatePayload.creditCardId   = null
      updatePayload.creditCardName = null
      dbUpdates[`users/${userId}/transactions/${(await params).id}`] = { ...original, ...updatePayload }

      const cardId = original.creditCardId
      if (cardId) {
        const ccSnap = await db.ref(`users/${userId}/creditCards/${cardId}`).get()
        if (ccSnap.exists()) {
          const cc = ccSnap.val()
          dbUpdates[`users/${userId}/creditCards/${cardId}/used`]      = Math.max(0, safeNum(cc.used) - safeNum(original.amount))
          dbUpdates[`users/${userId}/creditCards/${cardId}/updatedAt`] = new Date().toISOString()
        }
      }
    }

    dbUpdates[`users/${userId}/transactions/${(await params).id}`] = { ...original, ...updatePayload }
    // Commit atomically
    await db.ref().update(dbUpdates)

    const updated = await ref.get()
    return NextResponse.json({ success: true, data: updated.val() })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[PATCH /api/transactions/id]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  if (!isDatabaseKey((await params).id)) return NextResponse.json({ success: false, error: 'ID tidak valid' }, { status: 400 })

  try {
    const db  = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
    const ref = db.ref(`users/${userId}/transactions/${(await params).id}`)

    // If deleting a credit_expense, also reduce the card's used amount
    const snap = await ref.get()
    const tx = snap.exists() ? snap.val() as Transaction : null
    if (tx) {
      if (tx.isExternalTransfer || isDomainTransaction(tx)) {
        return NextResponse.json({ success: false, error: 'Ubah atau batalkan transaksi terkait lewat fitur asalnya' }, { status: 409 })
      }
      const isPurchase = isCreditCardPurchase(tx)
      const isCCPayment = (tx.tags || []).includes('credit_card_payment') || tx.categoryId === 'credit_card_payment'
      if (tx.creditCardId && (isPurchase || isCCPayment)) {
        const ccSnap = await db.ref(`users/${userId}/creditCards/${tx.creditCardId}`).get()
        if (ccSnap.exists()) {
          const cc    = ccSnap.val()
          // Deleting an expense refunds the card; deleting a payment restores the debt.
          const newUsed = isPurchase
            ? Math.max(0, safeNum(cc.used) - safeNum(tx.amount))
            : Math.max(0, safeNum(cc.used) + safeNum(tx.amount))
          await db.ref().update({
            [`users/${userId}/transactions/${(await params).id}`]: null,
            [`users/${userId}/creditCards/${tx.creditCardId}/used`]: newUsed,
            [`users/${userId}/creditCards/${tx.creditCardId}/updatedAt`]: new Date().toISOString(),
          })
          await deleteTransactionAttachment(userId, (await params).id, tx)
          return NextResponse.json({ success: true })
        }
      }
    }

    await ref.remove()
    if (tx) await deleteTransactionAttachment(userId, (await params).id, tx)
    return NextResponse.json({ success: true })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[DELETE /api/transactions/id]', err)
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
