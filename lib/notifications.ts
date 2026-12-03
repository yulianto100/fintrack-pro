import { getAdminDatabase } from './firebase-admin'
import { persistNotificationOnce } from './notifications-store'
import { calculateWalletBalance, inferOpeningBalance } from './wallet-balance'
import { acquireFinancialLocks } from './financial-lock'
import { todayDateKey } from './date-key'
import type { Deposit, SBNHolding, Transaction, WalletType } from '@/types'

type UserData = {
  portfolio?: {
    deposits?: Record<string, Deposit>
    sbn?: Record<string, SBNHolding>
  }
}

// web-push removed — no-op, returns false so callers skip push gracefully
export async function sendPushNotification(
  _userId: string,
  _title: string,
  _body: string,
  _data?: Record<string, unknown>
): Promise<boolean> {
  return false
}

const DAY_MS = 24 * 60 * 60 * 1000

async function requirePayoutReview(db: ReturnType<typeof getAdminDatabase>, userId: string, scope: 'deposits' | 'sbn', id: string): Promise<never> {
  const reviewRef = db.ref(`users/${userId}/financialRequests/payout-reviews/${scope}/${id}`)
  if (!(await reviewRef.get()).exists())
    await reviewRef.set({ status: 'pending', reason: 'unlinked_legacy_payout', createdAt: new Date().toISOString() })
  await persistNotificationOnce(userId, `payout_review_${scope}_${id}`, {
    type: 'general', title: 'Pencairan investasi perlu verifikasi',
    message: 'Ada transaksi lama yang belum dapat dikaitkan ke investasi ini. Verifikasi pencairan; saldo tidak dikredit ulang otomatis.',
    icon: '⚠️', link: scope === 'deposits' ? '/portfolio/deposito' : '/portfolio/sbn',
  }).catch((error) => console.warn('[payout review notification]', error))
  throw Object.assign(new Error('PAYOUT_REVIEW_REQUIRED: transaksi pencairan lama perlu verifikasi'), { code: 'PAYOUT_REVIEW_REQUIRED' })
}

function milestoneList(bankName: string) {
  return [
    { days: 3, key: 'h3', title: `Deposito ${bankName} jatuh tempo dalam 3 hari` },
    { days: 2, key: 'h2', title: `Deposito ${bankName} jatuh tempo dalam 2 hari` },
    { days: 1, key: 'h1', title: `Deposito ${bankName} jatuh tempo BESOK!` },
    { days: 0, key: 'h0', title: `Deposito ${bankName} cair HARI INI!` },
  ]
}

/**
 * Server-side payout for a matured deposit.
 * Idempotent:
 *  - deterministic tx key `deposit_payout_<id>` (new flow), and
 *  - durable markers on the holding.
 * Unlinked legacy payouts require review; equal descriptions/amounts do not prove ownership.
 */
export async function payoutMaturedDeposit(
  db: ReturnType<typeof getAdminDatabase>,
  userId: string,
  depositId: string,
  deposit: Deposit,
  holdingUpdates: Record<string, unknown> = {},
  expectedHolding?: Deposit,
): Promise<void> {
  // Serialize with every other money mutation on this account: the
  // check-then-act below is not atomic, so a cron run and a PATCH matured
  // could both read the tx list before the other's write landed and each
  // credit the wallet balance again. Callers hold no lock, so taking
  // 'ledger' here cannot deadlock.
  const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
  if (!releaseLock) throw new Error('PAYOUT_BUSY: pencairan sedang diproses')
  try {
  // Read under the ledger lock: callers may hold a stale pre-payout snapshot.
  const depositRef = db.ref(`users/${userId}/portfolio/deposits/${depositId}`)
  const depositSnap = await depositRef.get()
  if (!depositSnap.exists()) {
    if (Object.keys(holdingUpdates).length) throw new Error('PAYOUT_NOT_FOUND: deposito tidak ditemukan')
    return
  }
  const storedDeposit = depositSnap.val() as Deposit
  if (expectedHolding && ['nominal', 'interestRate', 'tenorMonths', 'startDate'].some(key =>
    storedDeposit[key as keyof Deposit] !== expectedHolding[key as keyof Deposit])) throw new Error('PAYOUT_STALE: investasi berubah, ulangi')
  deposit = { ...storedDeposit, ...holdingUpdates } as Deposit
  if (deposit.payoutTransactionId || deposit.maturedAt) {
    if (Object.keys(holdingUpdates).length) await depositRef.update(holdingUpdates)
    return
  }

  const payout = Number(
    deposit.netFinalValue ?? deposit.finalValue ?? (Number(deposit.nominal || 0) + Number(deposit.totalInterest || 0)),
  )
  if (!Number.isFinite(payout) || payout <= 0) {
    if (Object.keys(holdingUpdates).length) throw new Error('PAYOUT_INVALID: nominal pencairan tidak valid')
    return
  }

  const txKey = `deposit_payout_${depositId}`
  const txRef = db.ref(`users/${userId}/transactions/${txKey}`)
  const existing = await txRef.get()
  if (existing.exists()) {
    await depositRef.update({
      ...holdingUpdates,
      status: 'matured',
      payoutTransactionId: txKey,
      maturedAt: existing.val().createdAt || new Date().toISOString(),
    })
    return
  }

  const txSnap = await db.ref(`users/${userId}/transactions`).get()
  const allTxs: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []

  // A legacy row has no holding identity; matching bank/amount must never assign its receipt.
  const legacyPaid = allTxs.find(
    (t) =>
      t.type === 'income' &&
      !t.id?.startsWith('deposit_payout_') &&
      !t.tags?.includes('deposit_payout') &&
      [storedDeposit, deposit].some((candidate) => {
        const amount = Number(candidate.netFinalValue ?? candidate.finalValue ?? (Number(candidate.nominal || 0) + Number(candidate.totalInterest || 0)))
        return t.description === `Deposito jatuh tempo: ${candidate.bankName}` && Math.abs(Number(t.amount || 0) - amount) < 1
      }),
  )
  if (legacyPaid || (await db.ref(`users/${userId}/financialRequests/payout-reviews/deposits/${depositId}`).get()).exists())
    await requirePayoutReview(db, userId, 'deposits', depositId)

  const wallet = (deposit.targetWallet as WalletType) || 'bank'
  const accountId = deposit.targetWalletAccountId
  const now = new Date().toISOString()

  // Prefer the user's own "Investasi" income category so the payout shows up
  // exactly like a browser-created one; fall back to a stable synthetic id.
  let categoryId = 'deposit_payout'
  let categoryName = 'Investasi'
  let categoryIcon = '🏦'
  try {
    const catSnap = await db.ref(`users/${userId}/categories`).get()
    if (catSnap.exists()) {
      const cats = Object.values(catSnap.val() as Record<string, { id?: string; name?: string; icon?: string; type?: string }>)
      const inv = cats.find((c) => (c.name || '').toLowerCase() === 'investasi' && c.type === 'income')
      if (inv?.id) {
        categoryId = inv.id
        categoryName = inv.name || 'Investasi'
        categoryIcon = inv.icon || '🏦'
      }
    }
  } catch { /* category lookup is best-effort */ }

  const tx: Transaction = {
    id: txKey,
    userId,
    type: 'income',
    amount: payout,
    categoryId,
    categoryName,
    categoryIcon,
    description: `Deposito jatuh tempo: ${deposit.bankName}`,
    date: todayDateKey(),
    wallet,
    ...(accountId && { walletAccountId: accountId }),
    tags: ['deposit_payout'],
    createdAt: now,
    updatedAt: now,
  }

  const updates: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(holdingUpdates).map(([key, value]) => [`users/${userId}/portfolio/deposits/${depositId}/${key}`, value])),
    [`users/${userId}/transactions/${txKey}`]: tx,
    [`users/${userId}/portfolio/deposits/${depositId}/status`]: 'matured',
    [`users/${userId}/portfolio/deposits/${depositId}/payoutTransactionId`]: txKey,
    [`users/${userId}/portfolio/deposits/${depositId}/maturedAt`]: now,
    [`users/${userId}/portfolio/deposits/${depositId}/updatedAt`]: now,
  }

  // Credit the stored wallet account balance so the dashboard reflects the
  // proceeds even when the user never opens the portfolio page.
  if (accountId) {
    const accountSnap = await db.ref(`users/${userId}/walletAccounts/${accountId}`).get()
    if (accountSnap.exists()) {
      const account = accountSnap.val() as { balance?: number; openingBalance?: number }
      const opening = inferOpeningBalance(allTxs, wallet, accountId, account)
      updates[`users/${userId}/walletAccounts/${accountId}/openingBalance`] = opening
      updates[`users/${userId}/walletAccounts/${accountId}/balance`] =
        opening + calculateWalletBalance(allTxs, wallet, accountId) + payout
    }
  }

  await db.ref().update(updates)
  } finally {
    await releaseLock().catch(() => {})
  }
}

/**
 * Server-side payout for a matured SBN holding, keyed by holding identity.
 * Durable markers suppress replay; unlinked legacy rows require verification.
 */
export async function payoutMaturedSBN(
  db: ReturnType<typeof getAdminDatabase>,
  userId: string,
  sbnId: string,
  holding: SBNHolding,
  holdingUpdates: Record<string, unknown> = {},
  expectedHolding?: SBNHolding,
): Promise<void> {
  // Same check-then-act guard as the deposit payout: one atomic section per
  // account so the daily cron and the PATCH route can never both credit.
  const releaseLock = await acquireFinancialLocks(db, userId, ['ledger'])
  if (!releaseLock) throw new Error('PAYOUT_BUSY: pencairan sedang diproses')
  try {
  const holdingRef = db.ref(`users/${userId}/portfolio/sbn/${sbnId}`)
  const holdingSnap = await holdingRef.get()
  if (!holdingSnap.exists()) {
    if (Object.keys(holdingUpdates).length) throw new Error('PAYOUT_NOT_FOUND: SBN tidak ditemukan')
    return
  }
  const storedHolding = holdingSnap.val() as SBNHolding
  if (expectedHolding && ['nominal', 'annualRate', 'taxRate', 'tenorMonths', 'startDate'].some(key =>
    storedHolding[key as keyof SBNHolding] !== expectedHolding[key as keyof SBNHolding])) throw new Error('PAYOUT_STALE: investasi berubah, ulangi')
  holding = { ...storedHolding, ...holdingUpdates } as SBNHolding
  if (holding.payoutTransactionId || holding.maturedAt) {
    if (Object.keys(holdingUpdates).length) await holdingRef.update(holdingUpdates)
    return
  }
  const payout = Number(holding.totalFinal ?? (Number(holding.nominal || 0) + Number(holding.netReturn || 0)))
  if (!Number.isFinite(payout) || payout <= 0) {
    if (Object.keys(holdingUpdates).length) throw new Error('PAYOUT_INVALID: nominal pencairan tidak valid')
    return
  }

  const txKey = `sbn_payout_${sbnId}`
  const txRef = db.ref(`users/${userId}/transactions/${txKey}`)
  const existing = await txRef.get()
  if (existing.exists()) {
    await holdingRef.update({
      ...holdingUpdates,
      status: 'matured',
      payoutTransactionId: txKey,
      maturedAt: existing.val().createdAt || new Date().toISOString(),
    })
    return
  }

  const txSnap = await db.ref(`users/${userId}/transactions`).get()
  const allTxs: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
  const legacyPaid = allTxs.find(
    (t) =>
      t.type === 'income' &&
      !t.id?.startsWith('sbn_payout_') &&
      !t.tags?.includes('sbn_payout') &&
      [storedHolding, holding].some((candidate) => {
        const amount = Number(candidate.totalFinal ?? (Number(candidate.nominal || 0) + Number(candidate.netReturn || 0)))
        return t.description === `SBN jatuh tempo: ${candidate.seri}` && Math.abs(Number(t.amount || 0) - amount) < 1
      }),
  )
  if (legacyPaid || (await db.ref(`users/${userId}/financialRequests/payout-reviews/sbn/${sbnId}`).get()).exists())
    await requirePayoutReview(db, userId, 'sbn', sbnId)

  let categoryId = 'sbn_payout'
  let categoryName = 'Investasi'
  let categoryIcon = '🏛️'
  try {
    const catSnap = await db.ref(`users/${userId}/categories`).get()
    if (catSnap.exists()) {
      const cats = Object.values(catSnap.val() as Record<string, { id?: string; name?: string; icon?: string; type?: string }>)
      const inv = cats.find((c) => (c.name || '').toLowerCase() === 'investasi' && c.type === 'income')
      if (inv?.id) {
        categoryId = inv.id
        categoryName = inv.name || 'Investasi'
        categoryIcon = inv.icon || '🏛️'
      }
    }
  } catch { /* category lookup is best-effort */ }

  const now = new Date().toISOString()
  const tx: Transaction = {
    id: txKey,
    userId,
    type: 'income',
    amount: payout,
    categoryId,
    categoryName,
    categoryIcon,
    description: `SBN jatuh tempo: ${holding.seri}`,
    date: todayDateKey(),
    wallet: 'bank',
    tags: ['sbn_payout'],
    createdAt: now,
    updatedAt: now,
  }

  await db.ref().update({
    ...Object.fromEntries(Object.entries(holdingUpdates).map(([key, value]) => [`users/${userId}/portfolio/sbn/${sbnId}/${key}`, value])),
    [`users/${userId}/transactions/${txKey}`]: tx,
    [`users/${userId}/portfolio/sbn/${sbnId}/status`]: 'matured',
    [`users/${userId}/portfolio/sbn/${sbnId}/payoutTransactionId`]: txKey,
    [`users/${userId}/portfolio/sbn/${sbnId}/maturedAt`]: now,
    [`users/${userId}/portfolio/sbn/${sbnId}/updatedAt`]: now,
  })
  } finally {
    await releaseLock().catch(() => {})
  }
}

/**
 * Create the income transaction for a partial/full investment sale.
 * Idempotent: a deterministic key per (holding, sale) makes a retry a no-op.
 * Called by the stocks/gold sell routes so the money can never be lost when
 * the browser-side POST fails.
 */
export async function creditInvestmentSale(
  db: ReturnType<typeof getAdminDatabase>,
  userId: string,
  txKey: string,
  params: {
    amount: number
    description: string
    wallet: WalletType
    walletAccountId?: string
    tag: string
  },
  relatedUpdates: Record<string, unknown> = {},
): Promise<void> {
  const amount = Number(params.amount)
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Nominal pencairan tidak valid')
  if (!['cash', 'bank', 'ewallet'].includes(params.wallet)) throw new Error('Wallet tujuan tidak valid')
  if (params.walletAccountId) {
    if (/[.#$\[\]/]/.test(params.walletAccountId)) throw new Error('Akun tujuan tidak valid')
    const destination = await db.ref(`users/${userId}/walletAccounts/${params.walletAccountId}`).get()
    if (!destination.exists() || destination.val().type !== params.wallet) throw new Error('Akun tujuan tidak sesuai wallet')
  }

  const txRef = db.ref(`users/${userId}/transactions/${txKey}`)
  const existing = await txRef.get()
  if (existing.exists()) return

  let categoryId = 'investment_sale'
  let categoryName = 'Investasi'
  let categoryIcon = '📈'
  try {
    const catSnap = await db.ref(`users/${userId}/categories`).get()
    if (catSnap.exists()) {
      const cats = Object.values(catSnap.val() as Record<string, { id?: string; name?: string; icon?: string; type?: string }>)
      const inv = cats.find((c) => (c.name || '').toLowerCase() === 'investasi' && c.type === 'income')
      if (inv?.id) {
        categoryId = inv.id
        categoryName = inv.name || 'Investasi'
        categoryIcon = inv.icon || '📈'
      }
    }
  } catch { /* category lookup is best-effort */ }

  const now = new Date().toISOString()
  const tx: Transaction = {
    id: txKey,
    userId,
    type: 'income',
    amount,
    categoryId,
    categoryName,
    categoryIcon,
    description: params.description,
    date: todayDateKey(),
    wallet: params.wallet,
    ...(params.walletAccountId && { walletAccountId: params.walletAccountId }),
    tags: [params.tag],
    createdAt: now,
    updatedAt: now,
  }

  const updates: Record<string, unknown> = {
    ...relatedUpdates,
    [`users/${userId}/transactions/${txKey}`]: tx,
  }

  // Credit the stored wallet account balance in the same atomic write, so the
  // proceeds are visible even when the browser-side sync never runs (it was a
  // silent-catch fire-and-forget — a failure left the tx recorded but the
  // stored balance stale).
  if (params.walletAccountId) {
    const accountSnap = await db.ref(`users/${userId}/walletAccounts/${params.walletAccountId}`).get()
    if (accountSnap.exists()) {
      const txSnap = await db.ref(`users/${userId}/transactions`).get()
      const allTxs: Transaction[] = txSnap.exists() ? Object.values(txSnap.val()) : []
      const account = accountSnap.val() as { balance?: number; openingBalance?: number }
      const opening = inferOpeningBalance(allTxs, params.wallet, params.walletAccountId, account)
      updates[`users/${userId}/walletAccounts/${params.walletAccountId}/openingBalance`] = opening
      updates[`users/${userId}/walletAccounts/${params.walletAccountId}/balance`] =
        opening + calculateWalletBalance(allTxs, params.wallet, params.walletAccountId) + amount
    }
  }

  await db.ref().update(updates)
}

export async function checkDepositNotifications(): Promise<void> {
  const db = getAdminDatabase()
  const snapshot = await db.ref('users').get()
  if (!snapshot.exists()) return

  const users = snapshot.val() as Record<string, UserData>
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  for (const [userId, userData] of Object.entries(users)) {
    try {
      // SBN matured repair — independent of deposits (runs even for users
      // without any deposit) so payouts never depend on the browser.
      const sbnHoldings = userData.portfolio?.sbn
      if (sbnHoldings) {
        for (const [sbnId, holding] of Object.entries(sbnHoldings)) {
          try {
            const maturity = new Date(holding.maturityDate)
            if (Number.isNaN(maturity.getTime())) continue
            if (holding.status === 'matured' || (holding.status === 'active' && maturity.getTime() <= Date.now())) {
              await payoutMaturedSBN(db, userId, sbnId, holding)
            }
          } catch (err) {
            console.warn(`[sbn check] user=${userId} sbn=${sbnId}`, err)
          }
        }
      }

      const deposits = userData.portfolio?.deposits
      if (!deposits) continue

      for (const [depositId, deposit] of Object.entries(deposits)) {
        try {
          const maturityDate = new Date(deposit.maturityDate)
          if (Number.isNaN(maturityDate.getTime())) continue
          maturityDate.setHours(0, 0, 0, 0)
          const daysUntilMaturity = Math.round((maturityDate.getTime() - today.getTime()) / DAY_MS)

          // Matured deposits: repair any that were flipped by the old cron
          // without ever being paid out (idempotent — skips when already paid).
          if (deposit.status === 'matured') {
            if (daysUntilMaturity <= 0) await payoutMaturedDeposit(db, userId, depositId, deposit)
            continue
          }
          if (deposit.status !== 'active') continue

          const notifSent = (deposit.notificationSent || {}) as Record<string, boolean>
          const nominal = Number(deposit.nominal || 0)

          for (const milestone of milestoneList(deposit.bankName)) {
            if (daysUntilMaturity !== milestone.days || notifSent[milestone.key]) continue
            let persisted: string | null = null
            try {
              persisted = await persistNotificationOnce(userId, `deposit_maturity_${depositId}_${milestone.days}`, {
                type: 'deposit_maturity',
                title: milestone.title,
                message: `Nominal Rp ${nominal.toLocaleString('id-ID')} akan kembali ke saldo.`,
                icon: '🏦',
                link: '/portfolio/deposito',
              })
            } catch (err) {
              console.warn('[deposit notification persist]', err)
            }
            // Only mark the milestone as sent when the notification actually
            // persisted — otherwise it could never be retried.
            if (persisted) {
              await db.ref(`users/${userId}/portfolio/deposits/${depositId}/notificationSent/${milestone.key}`).set(true)
            }
          }

          if (daysUntilMaturity <= 0) {
            await payoutMaturedDeposit(db, userId, depositId, deposit)
          }
        } catch (err) {
          console.warn(`[deposit check] user=${userId} deposit=${depositId}`, err)
        }
      }
    } catch (err) {
      console.warn(`[deposit check] user=${userId}`, err)
    }
  }
}
