// ============================================
// FINUVO - TypeScript Types (v3)
// ============================================

export type WalletType = 'cash' | 'bank' | 'ewallet'
export type WalletAccountType = 'bank' | 'ewallet'

export interface User {
  id: string; email: string; name: string; image?: string; createdAt: string
}

// ---- WALLET ACCOUNTS ----
export interface WalletAccount {
  id: string
  userId: string
  type: WalletAccountType
  name: string
  balance: number
  openingBalance?: number
  createdAt: string
  updatedAt: string
}

// ---- TRANSACTIONS ----
export interface Category {
  id: string; name: string; icon: string
  type: 'income' | 'expense' | 'credit_expense' | 'transfer' | 'loan_given' | 'loan_repayment' | 'loan_writeoff'
  color: string; userId: string; createdAt: string
}

export type TransactionType = 'income' | 'expense' | 'credit_expense' | 'transfer' | 'loan_given' | 'loan_repayment' | 'loan_writeoff'

export interface Transaction {
  id: string; userId: string; type: TransactionType
  amount: number; categoryId: string; categoryName?: string; categoryIcon?: string
  description: string; date: string; wallet?: WalletType; toWallet?: WalletType
  walletAccountId?: string
  toWalletAccountId?: string
  tags?: string[]; createdAt: string; updatedAt: string
  attachmentUrl?: string
  attachmentPath?: string
  attachmentType?: 'image' | 'pdf'
  attachmentSize?: number
  splitGroupId?: string
  splitIndex?: number
  splitCount?: number
  // Credit card payment fields
  paymentMethod?:  'wallet' | 'credit_card'
  creditCardId?:   string
  creditCardName?: string
  // External (cross-user) transfer fields
  isExternalTransfer?: boolean
  toUserId?: string
  toUserName?: string
  fromUserId?: string
  fromUserName?: string
  loanId?: string
  loanPersonName?: string
}

export interface WalletBalance { cash: number; bank: number; ewallet: number; total: number }
export interface MonthlyStats  { income: number; expense: number; balance: number; month: string }

// ---- PORTFOLIO: GOLD ----
export type GoldSource  = 'antam' | 'pegadaian' | 'treasury' | 'ubs' | 'galeri24'
export type GoldType    = 'digital' | 'fisik'

export interface GoldHolding {
  id: string; userId: string
  goldType:  GoldType
  source:    GoldSource
  grams:     number
  buyPrice?: number
  buyDate?:  string
  notes?:    string
  realizedProfit?: number
  createdAt: string; updatedAt: string
}

export interface GoldPrice {
  source:    GoldSource
  buyPrice:  number
  sellPrice: number
  spread:    number
  updatedAt: string
  currency:  string
  isLive:    boolean
  sourceUrl?: string
  vendorUpdatedAt?: string
  staleSince?: string
}

export interface GoldPriceMap { [key: string]: GoldPrice }

// ---- PORTFOLIO: STOCKS ----
export interface StockHolding {
  id: string; userId: string; symbol: string; lots: number; avgPrice: number
  buyDate?: string; notes?: string
  realizedProfit?: number
  createdAt: string; updatedAt: string
}

export interface StockPrice {
  symbol: string; name: string; currentPrice: number
  change: number; changePercent: number; volume?: number; updatedAt: string; isStale?: boolean
}

export interface StockWithValue extends StockHolding {
  currentPrice: number; currentValue: number; costBasis: number
  profitLoss: number; profitLossPercent: number; stockInfo?: StockPrice
}

// ---- PORTFOLIO: DEPOSITS ----
export interface Deposit {
  id: string; userId: string; bankName: string
  nominal: number; interestRate: number; tenorMonths: number
  startDate: string; maturityDate: string
  finalValue: number; totalInterest: number
  taxRate?: number
  netInterest?: number
  netFinalValue?: number
  status: 'active' | 'matured' | 'withdrawn'
  notes?: string
  payoutTransactionId?: string
  maturedAt?: string
  notificationSent?: { h3?: boolean; h2?: boolean; h1?: boolean; h0?: boolean }
  // Target wallet for maturity payout
  targetWallet?: string
  targetWalletAccountId?: string
  targetWalletAccountName?: string
  createdAt: string; updatedAt: string
}

export interface DepositWithCountdown extends Deposit {
  daysRemaining: number; percentComplete: number; currentValue: number
}

// ---- PORTFOLIO: SBN ----
export type SBNType = 'ORI' | 'SR' | 'SBR' | 'ST' | 'SBSN'

export interface SBNHolding {
  id: string
  userId: string
  seri: string
  type: SBNType
  nominal: number
  annualRate: number
  taxRate: number
  tenorMonths: number
  startDate: string
  maturityDate: string
  grossReturn: number
  taxAmount: number
  netReturn: number
  totalFinal: number
  status: 'active' | 'matured'
  notes?: string
  payoutTransactionId?: string
  maturedAt?: string
  createdAt: string
  updatedAt: string
}

// ---- PORTFOLIO: REKSADANA ----
export type ReksadanaType = 'pasar_uang' | 'pendapatan_tetap' | 'campuran' | 'saham' | 'indeks'

export interface ReksadanaHolding {
  id: string
  userId: string
  productName: string
  manager: string
  type: ReksadanaType
  unit: number
  buyNAV: number
  currentNAV: number
  buyDate: string
  notes?: string
  createdAt: string
  updatedAt: string
}

// ---- PORTFOLIO: FOREIGN CURRENCY (VALAS) ----
export type CurrencyCode = 'USD' | 'SGD' | 'EUR' | 'JPY' | 'GBP' | 'AUD'

export interface CurrencyHolding {
  id: string
  userId: string
  currency: CurrencyCode
  amount: number
  /** Harga beli rata-rata dalam IDR per 1 unit mata uang. */
  avgRate: number
  buyDate?: string
  notes?: string
  createdAt: string
  updatedAt: string
}

export interface FxRate {
  currency: CurrencyCode
  /** Kurs mid-market dalam IDR per 1 unit mata uang. */
  rate: number
  change: number
  changePercent: number
  previousRate?: number
  updatedAt: string
  isStale?: boolean
  source: 'zpi' | 'yahoo' | 'last-known'
}

export type FxRateMap = Partial<Record<CurrencyCode, FxRate>>

export interface CurrencyWithValue extends CurrencyHolding {
  currentRate: number
  currentValue: number
  costBasis: number
  profitLoss: number
  profitLossPercent: number
  rateInfo?: FxRate
}

// ---- PORTFOLIO SUMMARY ----
export interface PortfolioSummary {
  gold:      { totalGrams: number; totalValue: number; totalPnl: number; prices: GoldPriceMap }
  stocks:    { totalValue: number; totalCost: number; totalProfitLoss: number; totalProfitLossPercent: number }
  deposits:  { totalNominal: number; totalFinalValue: number; count: number }
  sbn:       { totalNominal: number; totalNetReturn: number; count: number }
  reksadana: { totalValue: number; totalCost: number; totalPnl: number; count: number }
  currencies: { totalValue: number; totalCost: number; totalPnl: number; count: number }
  totalNetWorth: number
}

// ---- SMART INSIGHTS ----
export interface Insight {
  type:    'warning' | 'info' | 'success' | 'critical'
  icon:    string
  title:   string
  message: string
  actionLabel?: string
  actionHref?: string
  priority?: number
}

// ---- NOTIFICATIONS ----
export interface PushSubscriptionData { userId: string; subscription: PushSubscription; createdAt: string }
export interface Notification {
  id: string; userId: string
  type: 'deposit_maturity' | 'price_alert' | 'general' | 'budget_warning' | 'bill_due' | 'recurring_run' | 'cc_due'
  title: string; message: string; data?: Record<string, unknown>
  read: boolean; createdAt: string
  link?: string
  icon?: string
}


// ---- LOANS / PIUTANG ----
export type LoanStatus = 'active' | 'paid' | 'overdue' | 'written_off'

export interface Loan {
  id: string
  userId: string
  personName: string
  principalAmount: number
  paidAmount: number
  remainingAmount: number
  status: LoanStatus
  loanDate: string
  dueDate?: string
  note?: string
  wallet?: WalletType
  walletAccountId?: string
  walletAccountName?: string
  transactionId?: string
  createdAt: string
  updatedAt: string
}

export interface LoanPayment {
  id: string
  userId: string
  loanId: string
  amount: number
  paymentDate: string
  wallet?: WalletType
  walletAccountId?: string
  walletAccountName?: string
  note?: string
  transactionId?: string
  createdAt: string
}

// ---- API ----
export interface ApiResponse<T> { success: boolean; data?: T; error?: string; message?: string }

// ---- FILTERS ----
export interface TransactionFilters {
  month?: string; year?: string; categoryId?: string
  type?: TransactionType; wallet?: WalletType; search?: string
  tags?: string[]
  date?: string
  dateFrom?: string; dateTo?: string
  minAmount?: number; maxAmount?: number
  walletAccountId?: string
  attachment?: 'yes' | 'no'
}

// ---- EXPORT ----
export interface ExportData {
  transactions: Transaction[]; categories: Category[]
  portfolio: {
    gold: GoldHolding[]; stocks: StockHolding[]; deposits: Deposit[]
    sbn?: SBNHolding[]; reksadana?: ReksadanaHolding[]; currencies?: CurrencyHolding[]
  }
  exportedAt: string; userId: string
}

// ---- FINANCIAL GOALS ----
export interface Goal {
  id:          string
  userId:      string
  title:       string
  targetAmount: number
  currentAmount: number
  icon:        string
  color:       string
  createdAt:   string
  updatedAt:   string
}

// ---- NET WORTH HISTORY ----
export interface NetWorthSnapshot {
  id:        string
  userId:    string
  value:     number
  createdAt: string
}

// ---- BUDGET ----
export interface BudgetCategory {
  id:         string
  userId:     string
  categoryId: string
  categoryName?: string
  categoryIcon?: string
  categoryColor?: string
  limitAmount: number
  month:      string
  createdAt:  string
  updatedAt:  string
}

export interface BudgetStatus extends BudgetCategory {
  spent:   number
  percent: number
  remaining: number
}

// ---- IMPORT LOG ----
export interface ImportLog {
  id:          string
  userId:      string
  fileName:    string
  totalRows:   number
  imported:    number
  skipped:     number
  createdAt:   string
}

// ---- RECURRING TRANSACTIONS ----
export type RecurringFrequency = 'daily' | 'weekly' | 'monthly'

export interface RecurringTransaction {
  id: string
  userId: string
  type: 'income' | 'expense'
  amount: number
  categoryId: string
  categoryName?: string
  categoryIcon?: string
  wallet: WalletType
  walletAccountId?: string
  paymentMethod?: 'wallet' | 'credit_card'
  creditCardId?: string
  creditCardName?: string
  description: string
  frequency: RecurringFrequency
  nextRunDate: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

// ---- CATEGORIZATION LEARNING ----
export interface CategoryLearning {
  keyword: string
  categoryId: string
  categoryName?: string
  updatedAt: string
}

// ---- NET WORTH BREAKDOWN ----
export interface NetWorthAsset {
  label: string
  value: number
  color: string
  type: 'asset' | 'liability'
}

// ── CREDIT CARD ─────────────────────────────────────────────────────────────
export interface CreditCard {
  id: string
  userId: string
  name: string
  bankName: string
  last4?: string
  limit: number
  used: number
  billingDate: number   // day of month 1–31
  dueDate: number       // day of month 1–31
  color?: string
  createdAt: string
  updatedAt: string
}

export interface CreditCardPayment {
  id: string
  userId: string
  creditCardId: string
  creditCardName?: string
  walletType: 'cash' | 'bank' | 'ewallet'
  walletAccountId?: string
  amount: number
  date: string
  notes?: string
  createdAt: string
}

export interface CreditCardInsight {
  type: 'warning' | 'info' | 'success' | 'danger'
  icon: string
  title: string
  message: string
}

export type BillRecurring = 'none' | 'monthly' | 'yearly'

export interface Bill {
  id: string
  userId: string
  name: string
  amount: number
  dueDate: string
  categoryId?: string
  categoryName?: string
  categoryIcon?: string
  isPaid: boolean
  paidDate?: string
  paidTransactionId?: string
  recurring: BillRecurring
  notes?: string
  createdAt: string
  updatedAt: string
}
