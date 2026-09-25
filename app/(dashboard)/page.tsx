'use client'

import { useCallback, useEffect, useMemo } from 'react'
import { useSearchParams } from 'next/navigation'
import { motion } from 'framer-motion'
import { useSession } from 'next-auth/react'
import { useApiList } from '@/hooks/useApiData'
import { useGoldPrices, useStockPrices } from '@/hooks/usePrices'
import { useBalanceVisibility } from '@/hooks/useBalanceVisibility'
import { useCountUp } from '@/hooks/useCountUp'
import { getCurrentMonth } from '@/lib/utils'
import { isExpenseForSummary, isExpenseForWalletBalance, isIncomeForWalletBalance } from '@/lib/transaction-rules'
import type {
  Transaction, GoldHolding, StockHolding,
  Deposit, BudgetStatus, SBNHolding, ReksadanaHolding, CreditCard,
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
  const { data: allTx, refetch: refetchAllTx } = useApiList<Transaction>('/api/transactions?limit=-1', { refreshMs: 60000 })
  const { data: creditCards } = useApiList<CreditCard>('/api/credit-cards', { refreshMs: 60000 })
  const { data: walletAccounts, refetch: refetchWalletAccounts } = useApiList<{ id: string; name: string; type: 'bank' | 'ewallet'; balance: number }>('/api/wallet-accounts', { refreshMs: 30000 })
  const { data: goldHoldings, refetch: refetchGoldHoldings } = useApiList<GoldHolding>('/api/portfolio/gold', { refreshMs: 60000 })
  const { data: stocks, refetch: refetchStocks } = useApiList<StockHolding>('/api/portfolio/stocks', { refreshMs: 60000 })
  const { data: deposits, refetch: refetchDeposits } = useApiList<Deposit>('/api/portfolio/deposits?status=all', { refreshMs: 60000 })
  const { data: sbnList, refetch: refetchSbn } = useApiList<SBNHolding>('/api/portfolio/sbn', { refreshMs: 120000 })
  const { data: reksadanaList, refetch: refetchReksadana } = useApiList<ReksadanaHolding>('/api/portfolio/reksadana', { refreshMs: 120000 })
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
    refetchBudgets()
    await Promise.all([refetchGoldPrices(), refetchStockPrices()])
  }, [
    refetchAllTx,
    refetchBudgets,
    refetchDeposits,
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

  const walletBalances = useMemo(() => {
    const balances = { cash: 0, bank: 0, ewallet: 0 }

    // Source of truth: recomputed wallet account balances (same as Akun page)
    const accounts = walletAccounts ?? []
    for (const acc of accounts) {
      if (acc.type === 'bank')    balances.bank    += acc.balance ?? 0
      else if (acc.type === 'ewallet') balances.ewallet += acc.balance ?? 0
    }

    // Cash: from transactions (no sub-account concept). Transfer in/out must be handled independently.
    allTx.forEach((t) => {
      if (isIncomeForWalletBalance(t) && t.wallet === 'cash') {
        balances.cash += t.amount
      }
      if (isExpenseForWalletBalance(t) && t.wallet === 'cash') {
        balances.cash -= t.amount
      }
      if (t.type === 'transfer') {
        if (t.wallet === 'cash') balances.cash -= t.amount
        if (t.toWallet === 'cash') balances.cash += t.amount
      }
    })

    return balances
  }, [allTx, walletAccounts])

  const goldValue = useMemo(
    () => goldHoldings.reduce((sum, h) => sum + h.grams * (goldPrices?.[h.source]?.sellPrice || 0), 0),
    [goldHoldings, goldPrices],
  )

  const depositValue = useMemo(
    () => deposits.filter((d) => d.status === 'active')
      .reduce((sum, d) => sum + (d.netFinalValue ?? d.finalValue ?? d.nominal ?? 0), 0),
    [deposits],
  )

  const stockValue = useMemo(
    () => (stocks || []).reduce((sum, h) => sum + h.lots * 100 * (stockPrices?.[h.symbol]?.currentPrice || 0), 0),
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
  // Outstanding card debt is a liability — "net" worth must subtract it.
  const cardDebt = useMemo(
    () => (creditCards || []).reduce((sum, c) => sum + (Number(c.used) || 0), 0),
    [creditCards],
  )
  const totalWealth = walletTotal + goldValue + depositValue + stockValue + sbnValue + reksadanaValue - cardDebt

  const animatedWealth = useCountUp(totalWealth, 800, !hidden && mounted)

  const monthlyChange = monthStats.balance
  const prevWealthBase = Math.max(1, totalWealth - monthlyChange)
  const monthlyChangePct = (monthlyChange / prevWealthBase) * 100

  useEffect(() => {
    if (totalWealth > 0) {
      fetch('/api/net-worth-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: totalWealth }),
      }).catch(() => {})
    }
  }, [totalWealth, allTx.length])

  useEffect(() => {
    const handler = () => refetchAllTx()
    window.addEventListener('fintrack:wallet-updated', handler)
    return () => window.removeEventListener('fintrack:wallet-updated', handler)
  }, [refetchAllTx])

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
