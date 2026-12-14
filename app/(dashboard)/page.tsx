'use client'

import { useCallback, useEffect, useMemo } from 'react'
import { useSearchParams } from 'next/navigation'
import { motion } from 'framer-motion'
import { useSession } from 'next-auth/react'
import { useApiData, useApiList } from '@/hooks/useApiData'
import { useGoldPrices, useStockPrices } from '@/hooks/usePrices'
import { useBalanceVisibility } from '@/hooks/useBalanceVisibility'
import { useCountUp } from '@/hooks/useCountUp'
import { getCurrentMonth } from '@/lib/utils'
import { isExpenseForSummary } from '@/lib/transaction-rules'
import { calculateWalletTotals } from '@/lib/wallet-balance'
import type {
  Transaction, GoldHolding, StockHolding, Loan,
  Deposit, BudgetStatus, SBNHolding, ReksadanaHolding, CurrencyHolding, FxRateMap, CreditCard,
} from '@/types'
import { QuickAddFAB } from '@/components/transactions/QuickAddFAB'
import { CreditCardDashboardSection } from '@/components/credit-card/CreditCardDashboardSection'
import { RecentTransactions } from '@/components/dashboard/RecentTransactions'
import { SmartInsights } from '@/components/dashboard/SmartInsights'
import { DashboardSectionHeader } from '@/components/dashboard/DashboardSectionHeader'
import { MonthlyCashflowCard } from '@/components/dashboard/MonthlyCashflowCard'
import { NetWorthCard } from '@/components/dashboard/NetWorthCard'
import { WalletSection } from '@/components/dashboard/WalletSection'
import { BudgetPaceGuard } from '@/components/dashboard/BudgetPaceGuard'
import { RecurringDueGuard } from '@/components/dashboard/RecurringDueGuard'
import { TopSpendingCategories } from '@/components/dashboard/TopSpendingCategories'
import { SavingsGoalProgress } from '@/components/dashboard/SavingsGoalProgress'
import { SkeletonHero } from '@/components/shared/Skeleton'
import { useRefreshContext } from './refresh-context'

export default function DashboardPage() {
  const searchParams = useSearchParams()
  const { data: session } = useSession()
  const { hidden, toggle, mounted } = useBalanceVisibility()
  const { setHandler } = useRefreshContext()
  const requestedAction = searchParams.get('action')

  // Full history (limit=-1 → unlimited, capped 10000 server-side): wallet
  // balances and monthly stats computed from a 500-row window silently drift
  // for accounts with more transactions.
  const { data: allTx, refetch: refetchAllTx, loading: txLoading, error: txError } = useApiList<Transaction>('/api/transactions?limit=-1', { refreshMs: 60000 })
  const { data: creditCards, loading: cardsLoading, error: cardsError } = useApiList<CreditCard>('/api/credit-cards', { refreshMs: 60000 })
  const { data: loans, loading: loansLoading, error: loansError } = useApiList<Loan>('/api/loans', { refreshMs: 60000 })
  const { data: walletAccounts, refetch: refetchWalletAccounts, loading: walletsLoading, error: walletsError } = useApiList<{ id: string; name: string; type: 'bank' | 'ewallet'; balance: number }>('/api/wallet-accounts', { refreshMs: 30000 })
  const { data: goldHoldings, refetch: refetchGoldHoldings, loading: goldHoldingsLoading, error: goldHoldingsError } = useApiList<GoldHolding>('/api/portfolio/gold', { refreshMs: 60000 })
  const { data: stocks, refetch: refetchStocks, loading: stocksLoading, error: stocksError } = useApiList<StockHolding>('/api/portfolio/stocks', { refreshMs: 60000 })
  const { data: deposits, refetch: refetchDeposits, loading: depositsLoading, error: depositsError } = useApiList<Deposit>('/api/portfolio/deposits?status=all', { refreshMs: 60000 })
  const { data: sbnList, refetch: refetchSbn, loading: sbnLoading, error: sbnError } = useApiList<SBNHolding>('/api/portfolio/sbn', { refreshMs: 120000 })
  const { data: reksadanaList, refetch: refetchReksadana, loading: fundsLoading, error: fundsError } = useApiList<ReksadanaHolding>('/api/portfolio/reksadana', { refreshMs: 120000 })
  const { data: currencyHoldings, refetch: refetchCurrencies, loading: currenciesLoading, error: currenciesError } = useApiList<CurrencyHolding>('/api/portfolio/currencies', { refreshMs: 120000 })
  const { data: fxRates, refetch: refetchFxRates, loading: fxLoading, error: fxError } = useApiData<FxRateMap>(
    currencyHoldings.length > 0 ? '/api/prices/fx' : null,
    { refreshMs: 60000 },
  )
  const { data: budgets, refetch: refetchBudgets } = useApiList<BudgetStatus>('/api/budget', { refreshMs: 60000 })

  const stockSymbols = useMemo(() => (stocks || []).map((s) => s.symbol), [stocks])
  const { prices: stockPrices, refetch: refetchStockPrices } = useStockPrices(stockSymbols)
  const { prices: goldPrices, refetch: refetchGoldPrices } = useGoldPrices()

  const refreshDashboard = useCallback(async () => {
    refetchAllTx()
    refetchWalletAccounts()
    refetchGoldHoldings()
    refetchStocks()
    refetchDeposits()
    refetchSbn()
    refetchReksadana()
    refetchCurrencies()
    refetchBudgets()
    await Promise.all([refetchGoldPrices(), refetchStockPrices(), refetchFxRates()])
  }, [
    refetchAllTx,
    refetchBudgets,
    refetchCurrencies,
    refetchDeposits,
    refetchFxRates,
    refetchGoldHoldings,
    refetchGoldPrices,
    refetchReksadana,
    refetchSbn,
    refetchStockPrices,
    refetchStocks,
    refetchWalletAccounts,
  ])

  useEffect(() => {
    setHandler(refreshDashboard)
    return () => setHandler(null)
  }, [refreshDashboard, setHandler])

  const monthStats = useMemo(() => {
    const currentMonth = getCurrentMonth()
    const income = allTx
      .filter((t) => t.type === 'income' && t.date.startsWith(currentMonth))
      .reduce((sum, t) => sum + t.amount, 0)
    const expense = allTx
      .filter((t) => isExpenseForSummary(t) && t.date.startsWith(currentMonth))
      .reduce((sum, t) => sum + t.amount, 0)

    return { income, expense, balance: income - expense }
  }, [allTx])

  const walletBalances = useMemo(() => calculateWalletTotals(allTx, walletAccounts), [allTx, walletAccounts])

  const goldValue = useMemo(
    () => goldHoldings.reduce((sum, h) => sum + h.grams * (goldPrices?.[h.source]?.sellPrice || h.buyPrice || 0), 0),
    [goldHoldings, goldPrices],
  )

  const depositValue = useMemo(
    () => deposits.filter((d) => d.status === 'active')
      .reduce((sum, d) => sum + (d.nominal || 0), 0),
    [deposits],
  )

  const stockValue = useMemo(
    () => (stocks || []).reduce((sum, h) => sum + h.lots * 100 * (stockPrices?.[h.symbol]?.currentPrice || h.avgPrice || 0), 0),
    [stocks, stockPrices],
  )

  const walletTotal = walletBalances.cash + walletBalances.bank + walletBalances.ewallet
  const sbnValue = useMemo(
    () => sbnList.filter((h) => h.status === 'active').reduce((sum, h) => sum + h.nominal, 0),
    [sbnList],
  )
  const reksadanaValue = useMemo(
    () => reksadanaList.reduce((sum, h) => sum + h.unit * h.currentNAV, 0),
    [reksadanaList],
  )
  // Missing quote falls back to the purchase rate so a held position is never
  // dropped from net worth; wealthComplete below blocks the daily snapshot
  // until every quote is live, so history never records a guess.
  const currencyValue = useMemo(
    () => currencyHoldings.reduce((sum, h) => sum + h.amount * (fxRates?.[h.currency]?.rate || h.avgRate || 0), 0),
    [currencyHoldings, fxRates],
  )
  // Outstanding card debt is a liability — "net" worth must subtract it.
  const cardDebt = useMemo(
    () => (creditCards || []).reduce((sum, c) => sum + (Number(c.used) || 0), 0),
    [creditCards],
  )
  const receivableValue = useMemo(() => loans.filter((loan) => loan.status !== 'written_off').reduce((sum, loan) => sum + Math.max(0, Number(loan.remainingAmount) || 0), 0), [loans])
  const totalWealth = walletTotal + goldValue + depositValue + stockValue + sbnValue + reksadanaValue + currencyValue + receivableValue - cardDebt

  const animatedWealth = useCountUp(totalWealth, 800, !hidden && mounted)

  const monthlyChange = monthStats.balance
  const prevWealthBase = Math.max(1, totalWealth - monthlyChange)
  const monthlyChangePct = (monthlyChange / prevWealthBase) * 100

  const wealthComplete = ![txLoading, cardsLoading, loansLoading, walletsLoading, goldHoldingsLoading, stocksLoading, depositsLoading, sbnLoading, fundsLoading, currenciesLoading].some(Boolean) &&
    ![txError, cardsError, loansError, walletsError, goldHoldingsError, stocksError, depositsError, sbnError, fundsError, currenciesError].some(Boolean) &&
    stocks.every(h => (stockPrices?.[h.symbol]?.currentPrice || 0) > 0 && !stockPrices[h.symbol]?.isStale) &&
    goldHoldings.every(h => (goldPrices?.[h.source]?.sellPrice || 0) > 0 && goldPrices?.[h.source]?.isLive) &&
    (currencyHoldings.length === 0 || (!fxLoading && !fxError && currencyHoldings.every(h => {
      const rate = fxRates?.[h.currency]
      return !!rate && rate.rate > 0 && !rate.isStale
    })))
  useEffect(() => {
    if (wealthComplete && Number.isFinite(totalWealth)) {
      fetch('/api/net-worth-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: totalWealth }),
      }).catch(() => {})
    }
  }, [totalWealth, allTx.length, wealthComplete])

  useEffect(() => {
    const handler = () => {
      refetchAllTx()
      refetchWalletAccounts()
    }
    window.addEventListener('fintrack:wallet-updated', handler)
    return () => window.removeEventListener('fintrack:wallet-updated', handler)
  }, [refetchAllTx, refetchWalletAccounts])

  useEffect(() => {
    if (requestedAction !== 'add') return
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event('finuvo:open-add-transaction'))
    }, 0)
    return () => window.clearTimeout(timer)
  }, [requestedAction])

  const firstName = session?.user?.name?.split(' ')[0] || 'User'
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Selamat pagi' : hour < 17 ? 'Selamat siang' : 'Selamat malam'
  const recentTransactions = useMemo(() => allTx.slice(0, 4), [allTx])

  return (
    <div className="mx-auto max-w-2xl px-4 pb-8 pt-2">
      <div className="space-y-4">
        <motion.section initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}>
          <p className="text-sm leading-snug" style={{ color: 'var(--text-muted)' }}>
            {greeting},
          </p>
          <h1 className="mt-1 font-display text-2xl font-bold leading-tight" style={{ color: 'var(--text-primary)', letterSpacing: 0 }}>
            {firstName}
          </h1>
        </motion.section>

        {allTx.length === 0 && !mounted ? (
          <SkeletonHero />
        ) : (
          <NetWorthCard
            totalWealth={totalWealth}
            animatedWealth={animatedWealth}
            monthlyChange={monthlyChange}
            monthlyChangePct={monthlyChangePct}
            hidden={hidden}
            mounted={mounted}
            onToggleHidden={toggle}
          />
        )}

        {!wealthComplete && <p className="text-xs" role="status" style={{ color: 'var(--text-muted)' }}>Valuasi sementara: sebagian data/harga belum tersedia atau memakai harga terakhir/modal. Riwayat tidak diperbarui.</p>}
        <MonthlyCashflowCard
          income={monthStats.income}
          expense={monthStats.expense}
          balance={monthStats.balance}
          hidden={hidden}
        />

        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.12 }}>
          <WalletSection walletBalances={walletBalances} hidden={hidden} />
        </motion.div>

        <BudgetPaceGuard transactions={allTx} budgets={budgets} />

        <RecurringDueGuard />

        <TopSpendingCategories transactions={allTx} />

        <SavingsGoalProgress transactions={allTx} />

        <SmartInsights
          transactions={allTx}
          goldHoldings={goldHoldings}
          stocks={stocks}
          deposits={deposits}
          totalWealth={totalWealth}
          goldValue={goldValue}
          stockValue={stockValue}
          walletTotal={walletTotal}
          budgets={budgets}
        />

        <CreditCardDashboardSection hidden={hidden} />

        <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.22 }} className="space-y-3">
          <DashboardSectionHeader title="Transaksi Terbaru" actionLabel="Lihat semua" actionHref="/transactions" />
          <RecentTransactions transactions={recentTransactions} hidden={hidden} />
        </motion.section>
      </div>

      <QuickAddFAB />
    </div>
  )
}
