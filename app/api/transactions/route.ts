import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { getAdminDatabase } from '@/lib/firebase-admin'
import { acquireFinancialLocks } from '@/lib/financial-lock'
import { calculateWalletBalance, ensureOpeningBalance } from '@/lib/wallet-balance'
import { isExpenseForSummary, hasCreditCardPaymentMarker, isIncomeForWalletBalance, isExpenseForWalletBalance, isCreditCardPurchase } from '@/lib/transaction-rules'
import { todayDateKey } from '@/lib/date-key'
import { persistNotificationOnce } from '@/lib/notifications-store'
import type { BudgetCategory, Transaction } from '@/types'
import { isValidDateKey, safeNum } from '@/lib/utils'
import { isDatabaseKey } from '@/lib/firebase-key'

async function getUserId(): Promise<string | null> {
  try {
    const session = await getServerSession(authOptions)
    const id = session?.user?.id
    if (!id || id === 'undefined') return null
    return id
  } catch { return null }
}

async function persistBudgetUsageNotification(
  db: ReturnType<typeof import('@/lib/firebase-admin').getAdminDatabase>,
  userId: string,
  tx: Transaction,
): Promise<void> {
  if (!isExpenseForSummary(tx) || !tx.categoryId || !tx.date) return

  const month = tx.date.slice(0, 7)
  // Plain fetch + in-memory filter — the ordered query requires `.indexOn` on
  // /transactions/date in the RTDB rules; without it Firebase throws
  // "Index not defined" and the notification silently never fires.
  const [budgetSnap, txSnap] = await Promise.all([
    db.ref(`users/${userId}/budgets`).get(),
    db.ref(`users/${userId}/transactions`).get(),
  ])
  if (!budgetSnap.exists()) return

  const budgets = Object.values(budgetSnap.val() as Record<string, BudgetCategory>)
  const matching = budgets.find((budget) => budget.categoryId === tx.categoryId && budget.month === month)
  if (!matching || matching.limitAmount <= 0) return

  const transactions = txSnap.exists()
    ? Object.values(txSnap.val() as Record<string, Transaction>)
    : []
  const spent = transactions
    .filter((item) => item.date?.startsWith(month) && item.categoryId === matching.categoryId && isExpenseForSummary(item))
    .reduce((sum, item) => sum + item.amount, 0)
  const percent = (spent / matching.limitAmount) * 100

  if (percent >= 100) {
    await persistNotificationOnce(userId, `budget_over_${matching.categoryId}_${month}`, {
      type: 'budget_warning',
      title: `Budget ${matching.categoryName || 'kategori'} terlampaui`,
      message: `Sudah Rp ${spent.toLocaleString('id-ID')} dari Rp ${matching.limitAmount.toLocaleString('id-ID')} bulan ini.`,
      icon: '⚠️',
      link: '/goals?tab=budget',
    })
  } else if (percent >= 90) {
    await persistNotificationOnce(userId, `budget_warn_${matching.categoryId}_${month}`, {
      type: 'budget_warning',
      title: `Budget ${matching.categoryName || 'kategori'} hampir habis`,
      message: `${percent.toFixed(0)}% dari Rp ${matching.limitAmount.toLocaleString('id-ID')} sudah terpakai.`,
      icon: '⚠️',
      link: '/goals?tab=budget',
    })
  }
}

export async function GET(request: Request) {
  const userId = await getUserId()
  if (!userId)
    return NextResponse.json({ success: false, error: 'Sesi tidak valid, silakan login ulang.' }, { status: 401 })

  const { searchParams } = new URL(request.url)
  const month           = searchParams.get('month')
  const categoryId      = searchParams.get('categoryId')
  const type            = searchParams.get('type')
  const wallet          = searchParams.get('wallet')
  const walletAccountId = searchParams.get('walletAccountId')
  const creditCardId = searchParams.get('creditCardId')
  const tagsParam       = searchParams.getAll('tag')
  const rawLimit        = parseInt(searchParams.get('limit') || '300', 10)
  const limit = rawLimit === -1 ? 500 : !Number.isFinite(rawLimit) || rawLimit <= 0 ? 300 : Math.min(rawLimit, 500)

  try {
    const db   = getAdminDatabase()
    const snap = await db.ref(`users/${userId}/transactions`).get()
    const source = snap.val() || {}
    const scope = new URLSearchParams(searchParams)
    scope.delete('cursor')
    scope.sort()
    const revision = createHash('sha256').update(JSON.stringify(source)).update(userId).update(scope.toString()).digest('hex')
    let offset = 0
    const cursor = searchParams.get('cursor')
    if (cursor) {
      try {
        const [savedRevision, savedOffset] = Buffer.from(cursor, 'base64url').toString().split(':')
        if (!/^[a-f0-9]{64}$/.test(savedRevision) || !/^\d+$/.test(savedOffset)) throw new Error('cursor')
        if (savedRevision !== revision) return NextResponse.json({ success: false, error: 'Data berubah; ulangi pembacaan' }, { status: 409 })
        offset = Number(savedOffset)
        if (!Number.isSafeInteger(offset)) throw new Error('cursor')
      } catch { return NextResponse.json({ success: false, error: 'Cursor tidak valid' }, { status: 400 }) }
    }
    let list: Transaction[] = Object.entries(source as Record<string, Transaction & { attachmentData?: string }>)
      .map(([key, tx]) => { const { attachmentData: _data, ...metadata } = tx; return { ...metadata, id: key } })

    if (creditCardId) list = list.filter(t => t.creditCardId === creditCardId)
    if (searchParams.get('cardPurchases') === '1') list = list.filter(isCreditCardPurchase)
    if (month)           list = list.filter((t) => t.date?.startsWith(month))
    if (categoryId)      list = list.filter((t) => t.categoryId === categoryId)
    if (type)            list = list.filter((t) => type === 'expense' ? isExpenseForSummary(t) : t.type === type)
    if (wallet)          list = list.filter((t) => t.wallet === wallet || t.toWallet === wallet)
    if (walletAccountId) list = list.filter(
      (t) => t.walletAccountId === walletAccountId || t.toWalletAccountId === walletAccountId
    )
    if (tagsParam.length > 0) {
      list = list.filter((t) => Array.isArray(t.tags) && tagsParam.some((tag) => t.tags?.includes(tag)))
    }

    list.sort((a, b) => (b.date || b.createdAt || '').localeCompare(a.date || a.createdAt || '') || b.id.localeCompare(a.id))
    const summaryMonth = month || todayDateKey().slice(0, 7)
    const monthly = list.filter(t => t.date?.startsWith(summaryMonth))
    const income = monthly.filter(t => t.type === 'income').reduce((sum, t) => sum + safeNum(t.amount), 0)
    const expense = monthly.filter(isExpenseForSummary).reduce((sum, t) => sum + safeNum(t.amount), 0)
    const account = monthly.reduce((sum, t) => {
      const from = t.walletAccountId === walletAccountId
      const to = t.toWalletAccountId === walletAccountId
      const incoming = from && isIncomeForWalletBalance(t) || (t.type === 'transfer' && to && !from)
      const outgoing = from && isExpenseForWalletBalance(t) || (t.type === 'transfer' && from && !to)
      if (!incoming && !outgoing) return sum
      if (incoming) sum.income += safeNum(t.amount); else sum.expense += safeNum(t.amount)
      sum.count++
      return sum
    }, { income: 0, expense: 0, count: 0 })
    const data: Transaction[] = []
    let bytes = 0
    for (const row of list.slice(offset, offset + limit)) {
      const size = Buffer.byteLength(JSON.stringify(row))
      if (size > 2 * 1024 * 1024) return NextResponse.json({ success: false, error: 'Satu transaksi terlalu besar untuk daftar' }, { status: 413 })
      if (bytes + size > 2 * 1024 * 1024) break
      data.push(row); bytes += size
    }
    const nextOffset = offset + data.length
    const nextCursor = nextOffset < list.length ? Buffer.from(`${revision}:${nextOffset}`).toString('base64url') : null
    return NextResponse.json({ success: true, data, total: list.length, truncated: !!nextCursor, nextCursor, revision,
      summary: { month: summaryMonth, income, expense, balance: income - expense, account } }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    console.error('[GET /api/transactions]', String(err))
    return NextResponse.json({ success: false, error: `Server error: ${String(err)}` }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const userId = await getUserId()
  if (!userId)
    return NextResponse.json({ success: false, error: 'Sesi tidak valid, silakan login ulang.' }, { status: 401 })

  try {
    const body = await request.json()
    const {
      type, amount, categoryId, description, date, wallet, toWallet,
      walletAccountId, toWalletAccountId, tags,
    } = body

    if ([walletAccountId, toWalletAccountId, body.creditCardId, categoryId].some((id) => id != null && id !== '' && !isDatabaseKey(id)))
      return NextResponse.json({ success: false, error: 'ID relasi tidak valid' }, { status: 400 })

    if (body.paymentMethod !== undefined && body.paymentMethod !== 'wallet' && body.paymentMethod !== 'credit_card')
      return NextResponse.json({ success: false, error: 'Metode pembayaran tidak valid' }, { status: 400 })
    const paymentMethod = body.paymentMethod === 'credit_card' ? 'credit_card' : 'wallet'
    const isCreditCardExpense = type === 'expense' && paymentMethod === 'credit_card'

    // Idempotency: one requestId per add intent — a timeout retry (or
    // double-submit) with the same id must not record the transaction twice.
    const requestId = body.requestId
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)))
      return NextResponse.json({ success: false, error: 'Request tidak valid' }, { status: 400 })

    // System-generated transactions (sell proceeds, maturity payouts) bypass categoryId
    const isSystemTransaction = body.isSystemTransaction === true

    const validTypes = ['income', 'expense', 'transfer']
    const validWallets = ['cash', 'bank', 'ewallet']
    const amt = Number(amount)
    if (!validTypes.includes(type))
      return NextResponse.json({ success: false, error: 'Tipe transaksi tidak valid' }, { status: 400 })
    if (hasCreditCardPaymentMarker(body) || (paymentMethod === 'credit_card' && type !== 'expense') ||
        (!isCreditCardExpense && body.creditCardId))
      return NextResponse.json({ success: false, error: 'Gunakan fitur pembayaran kartu untuk transaksi terkait' }, { status: 400 })
    if (!Number.isFinite(amt) || amt <= 0)
      return NextResponse.json({ success: false, error: 'Jumlah tidak valid' }, { status: 400 })
    if (!isValidDateKey(date))
      return NextResponse.json({ success: false, error: 'Tanggal tidak valid' }, { status: 400 })
    if (!wallet && !isCreditCardExpense)
      return NextResponse.json({ success: false, error: 'Wallet wajib dipilih' }, { status: 400 })
    if (wallet && !validWallets.includes(wallet))
      return NextResponse.json({ success: false, error: 'Wallet tidak valid' }, { status: 400 })
    if (toWallet && !validWallets.includes(toWallet))
      return NextResponse.json({ success: false, error: 'Wallet tujuan tidak valid' }, { status: 400 })
    if (isCreditCardExpense && !body.creditCardId)
      return NextResponse.json({ success: false, error: 'Kartu kredit wajib dipilih' }, { status: 400 })
    if (!categoryId && type !== 'transfer' && !isSystemTransaction)
      return NextResponse.json({ success: false, error: 'Kategori wajib dipilih' }, { status: 400 })

    if (type === 'transfer' && walletAccountId && toWalletAccountId && walletAccountId === toWalletAccountId)
      return NextResponse.json({ success: false, error: 'Akun asal dan tujuan tidak boleh sama' }, { status: 400 })

    const db = getAdminDatabase()
    const splitInput = body.splits
    const splitRows: Array<{ categoryId: string; amount: number; categoryName: string; categoryIcon: string }> = []
    if (splitInput !== undefined) {
      if (type !== 'expense' || !requestId || !Number.isSafeInteger(amt) ||
          !Array.isArray(splitInput) || splitInput.length < 2 || splitInput.length > 10 ||
          splitInput.some(part => !part || !isDatabaseKey(part.categoryId) ||
            typeof part.amount !== 'number' || !Number.isSafeInteger(part.amount) || part.amount <= 0) ||
          splitInput.reduce((sum, part) => sum + part.amount, 0) !== amt)
        return NextResponse.json({ success: false, error: 'Split harus 2–10 bagian rupiah utuh dengan total sama persis' }, { status: 400 })
      for (const part of splitInput) {
        const category = await db.ref(`users/${userId}/categories/${part.categoryId}`).get()
        if (!category.exists() || category.val().type !== 'expense' || hasCreditCardPaymentMarker(part))
          return NextResponse.json({ success: false, error: 'Kategori split tidak valid' }, { status: 400 })
        splitRows.push({ categoryId: part.categoryId, amount: part.amount,
          categoryName: category.val().name || '', categoryIcon: category.val().icon || '' })
      }
    }
    const needsBalanceCheck = (type === 'expense' || type === 'transfer') && !isCreditCardExpense
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Transaksi sedang diproses' }, { status: 409 })

    try {
    const txHash = requestId
      ? `tx_${createHash('sha256').update(`${userId}\0${requestId}`).digest('hex').slice(0, 40)}`
      : null
    if (txHash) {
      const splitReceipt = await db.ref(`users/${userId}/financialRequests/transaction-splits/${txHash}`).get()
      if (splitReceipt.exists()) return NextResponse.json({ success: true, data: splitReceipt.val().first, splitIds: splitReceipt.val().ids }, { status: 201 })
      const receipt = await db.ref(`users/${userId}/transactions/${txHash}`).get()
      if (receipt.exists()) return NextResponse.json({ success: true, data: receipt.val() }, { status: 201 })
    }
    const openingBalance = walletAccountId
      ? await ensureOpeningBalance(db, userId, wallet, walletAccountId)
      : 0
    const accountIds = [...new Set([walletAccountId, toWalletAccountId].filter(Boolean))] as string[]
    if (accountIds.length > 0) {
      const accountSnaps = await Promise.all(
        accountIds.map((id) => db.ref(`users/${userId}/walletAccounts/${id}`).get())
      )
      for (let i = 0; i < accountSnaps.length; i += 1) {
        if (!accountSnaps[i].exists())
          return NextResponse.json({ success: false, error: 'Akun wallet tidak valid' }, { status: 400 })
        const account = accountSnaps[i].val() as { type?: string }
        const id = accountIds[i]
        const expectedType = id === walletAccountId ? wallet : toWallet
        if (!expectedType || account.type !== expectedType)
          return NextResponse.json({ success: false, error: 'Akun wallet tidak sesuai tipe wallet' }, { status: 400 })
      }
    }

    // Wallet validation is skipped for credit card expenses —
    // they do not deduct from wallet balance.
    // ── BALANCE VALIDATION (lightweight) ────────────────────────────────────────
    // Use walletAccounts balance directly instead of recomputing from all transactions
    if (needsBalanceCheck) {
      const txSnap = await db.ref(`users/${userId}/transactions`).get()
      const currentBalance = calculateWalletBalance(
        txSnap.exists() ? Object.values(txSnap.val()) : [],
        wallet,
        walletAccountId,
        openingBalance,
      )
      if (currentBalance < amt) {
        return NextResponse.json({
          success: false,
          error: `Saldo tidak cukup. Saldo tersedia: Rp ${currentBalance.toLocaleString('id-ID')}`,
          currentBalance,
        }, { status: 400 })
      }
    }
    // ─────────────────────────────────────────────────────────────────────────

    // ── CREDIT CARD VALIDATION ────────────────────────────────────────────
    let creditCardForUpdate: { used?: number; limit?: number } | null = null
    if (isCreditCardExpense) {
      const ccSnap = await db.ref(`users/${userId}/creditCards/${body.creditCardId}`).get()
      if (!ccSnap.exists()) {
        return NextResponse.json({ success: false, error: 'Kartu kredit tidak ditemukan' }, { status: 400 })
      }
      const cc = ccSnap.val()
      creditCardForUpdate = cc
      const remaining = safeNum(cc.limit) - safeNum(cc.used)
      if (amt > remaining) {
        return NextResponse.json({
          success: false,
          error: `Melebihi sisa limit kartu. Sisa limit: Rp ${remaining.toLocaleString('id-ID')}`,
        }, { status: 400 })
      }
    }

    const txRef  = db.ref(`users/${userId}/transactions`)
    const newRef = txHash ? { key: txHash } : txRef.push()

    let categoryName = '', categoryIcon = ''
    if (categoryId && categoryId !== 'transfer') {
      try {
        const catSnap = await db.ref(`users/${userId}/categories/${categoryId}`).get()
        if (catSnap.exists()) { const c = catSnap.val(); categoryName = c.name || ''; categoryIcon = c.icon || '' }
      } catch { /* ignore */ }
    }

    // Credit card purchases are stored as 'credit_expense' — they don't reduce wallet
    const now = new Date().toISOString()
    const txType: Transaction['type'] = isCreditCardExpense ? 'credit_expense' : type

    const tx: Transaction = {
      id:          newRef.key!,
      userId,
      type:        txType,
      amount:      amt,
      categoryId:  categoryId || 'transfer',
      categoryName,
      categoryIcon,
      description: description || '',
      date,
      ...(wallet && !isCreditCardExpense && { wallet }),
      ...(toWallet          && { toWallet }),
      ...(walletAccountId   && !isCreditCardExpense && { walletAccountId }),
      ...(toWalletAccountId && type === 'transfer' && { toWalletAccountId }),
      tags:        Array.isArray(tags) ? tags : [],
      // ── Credit card fields ───────────────────────────────────────────────
      paymentMethod,
      ...(body.creditCardId   && { creditCardId:   body.creditCardId }),
      ...(body.creditCardName && { creditCardName: body.creditCardName }),
      createdAt:   now,
      updatedAt:   now,
    }

    const records: Transaction[] = splitRows.length ? splitRows.map((part, index) => ({
      ...tx, ...part, id: index === 0 ? tx.id : `${tx.id}_part${index + 1}`,
      splitGroupId: tx.id, splitIndex: index + 1, splitCount: splitRows.length,
    })) : [tx]
    const updates: Record<string, unknown> = {}
    for (const record of records) updates[`users/${userId}/transactions/${record.id}`] = record
    if (splitRows.length) updates[`users/${userId}/financialRequests/transaction-splits/${tx.id}`] = {
      first: records[0], ids: records.map(record => record.id), createdAt: now,
    }

    // ── UPDATE CREDIT CARD USED AMOUNT ──────────────────────────────────────
    if (isCreditCardExpense) {
      updates[`users/${userId}/creditCards/${body.creditCardId}/used`] =
        safeNum(creditCardForUpdate?.used) + amt
      updates[`users/${userId}/creditCards/${body.creditCardId}/updatedAt`] = now
    }

    await db.ref().update(updates)

    // Fire-and-forget: don't block the response for budget notifications
    for (const record of records) persistBudgetUsageNotification(db, userId, record).catch((err) => {
      console.warn('[budget notification persist]', err)
    })

      return NextResponse.json({ success: true, data: records[0], ...(splitRows.length && { splitIds: records.map(record => record.id) }) }, { status: 201 })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    console.error('[POST /api/transactions]', String(err))
    return NextResponse.json({ success: false, error: `Gagal menyimpan: ${String(err)}` }, { status: 500 })
  }
}

export async function PUT(request: Request) {
  const userId = await getUserId()
  if (!userId) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  try {
    const { transactions } = await request.json()
    if (!Array.isArray(transactions))
      return NextResponse.json({ success: false, error: 'transactions array required' }, { status: 400 })

    const MAX_ITEMS = 100
    if (transactions.length === 0)
      return NextResponse.json({ success: false, error: 'transactions array kosong' }, { status: 400 })
    if (transactions.length > MAX_ITEMS)
      return NextResponse.json({ success: false, error: `Maksimal ${MAX_ITEMS} transaksi per request` }, { status: 400 })

    const db    = getAdminDatabase()
    const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
    if (!releaseLock)
      return NextResponse.json({ success: false, error: 'Import sedang diproses' }, { status: 409 })

    try {
    const ref   = db.ref(`users/${userId}/transactions`)
    const batch: Record<string, Transaction> = {}

    const errors: string[] = []
    transactions.forEach((t: Partial<Transaction>, idx: number) => {
      if (t.walletAccountId || t.toWalletAccountId || t.creditCardId || t.loanId || t.isExternalTransfer ||
          hasCreditCardPaymentMarker(t) || t.type === 'credit_expense' || t.type?.startsWith('loan_')) {
        errors.push(`row ${idx}: restore transaksi berelasi belum didukung`)
        return
      }
      if (t.userId && t.userId !== userId) {
        errors.push(`row ${idx}: userId tidak valid`)
        return
      }
      const amount = Number(t.amount)
      const type = t.type
      const date = t.date
      const wallet = t.wallet
      if (!Number.isFinite(amount) || amount <= 0) {
        errors.push(`row ${idx}: amount harus > 0 dan finite`)
        return
      }
      if (!type || !['income', 'expense', 'transfer', 'credit_expense', 'loan_given', 'loan_repayment', 'loan_writeoff'].includes(type)) {
        errors.push(`row ${idx}: type tidak valid`)
        return
      }
      if (!isValidDateKey(date)) {
        errors.push(`row ${idx}: date tidak valid`)
        return
      }
      if (wallet !== undefined && !['cash', 'bank', 'ewallet'].includes(wallet)) {
        errors.push(`row ${idx}: wallet tidak valid`)
        return
      }
      if (t.categoryId !== undefined && typeof t.categoryId !== 'string') {
        errors.push(`row ${idx}: categoryId harus string`)
        return
      }
      const key = ref.push().key!
      batch[key] = {
        id: key,
        userId,
        type,
        amount,
        date,
        description: typeof t.description === 'string' ? t.description : '',
        categoryId: typeof t.categoryId === 'string' ? t.categoryId : 'imported',
        ...(typeof t.categoryName === 'string' && { categoryName: t.categoryName }),
        ...(typeof t.categoryIcon === 'string' && { categoryIcon: t.categoryIcon }),
        ...(wallet && { wallet }),
        ...(typeof t.toWallet === 'string' && ['cash', 'bank', 'ewallet'].includes(t.toWallet) && { toWallet: t.toWallet }),
        tags: Array.isArray(t.tags) ? t.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 8) : ['imported'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as Transaction
    })

    if (errors.length > 0)
      return NextResponse.json({ success: false, error: 'Validasi gagal', errors }, { status: 400 })

    await ref.update(batch)
    return NextResponse.json({ success: true, data: { imported: transactions.length } })
    } finally {
      await releaseLock().catch(() => {})
    }
  } catch (err) {
    return NextResponse.json({ success: false, error: String(err) }, { status: 500 })
  }
}
