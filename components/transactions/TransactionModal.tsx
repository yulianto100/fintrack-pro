'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { X, ArrowDownCircle, ArrowUpCircle, ArrowLeftRight, ChevronRight, Search, User, CheckCircle2, AlertCircle, Camera, FileText } from 'lucide-react'
import { useTransactions } from '@/hooks/useTransactions'
import { useApiList } from '@/hooks/useApiData'
import type { Category, Transaction, TransactionType, WalletType, WalletAccount, CreditCard } from '@/types'
import { capitalizeWords, formatCurrency } from '@/lib/utils'
import { learnCategoryMapping } from '@/lib/categorization'
import { isCreditCardPayment } from '@/lib/transaction-rules'
import { findDuplicateTransaction } from '@/lib/duplicate-transaction'
import toast from 'react-hot-toast'
import type { RecurringFrequency } from '@/types'
import { SkeletonCard } from '@/components/shared/Skeleton'
import { AttachmentLightbox } from '@/components/transactions/AttachmentLightbox'
import { SmartCategorySuggestions } from '@/components/transactions/SmartCategorySuggestions'
import { haptics } from '@/lib/haptics'
import { todayDateKey } from '@/lib/date-key'

const RECURRING_FREQS: { value: RecurringFrequency; label: string; icon: string }[] = [
  { value: 'daily',   label: 'Harian',   icon: '🌅' },
  { value: 'weekly',  label: 'Mingguan', icon: '📅' },
  { value: 'monthly', label: 'Bulanan',  icon: '🗓️' },
]

interface Props {
  transaction?: Transaction
  defaultType?: TransactionType
  onClose: (updated?: Transaction) => void
}

const TABS = [
  { type: 'expense'  as TransactionType, icon: <ArrowDownCircle size={16}/>, label: 'Keluar',   color: 'var(--red)'    },
  { type: 'income'   as TransactionType, icon: <ArrowUpCircle   size={16}/>, label: 'Masuk',    color: 'var(--accent)' },
  { type: 'transfer' as TransactionType, icon: <ArrowLeftRight  size={16}/>, label: 'Transfer', color: 'var(--blue)'   },
]

const WALLET_TYPES: { value: WalletType; icon: string; label: string }[] = [
  { value: 'cash',    icon: '💵', label: 'Cash'    },
  { value: 'bank',    icon: '🏦', label: 'Bank'    },
  { value: 'ewallet', icon: '📱', label: 'E-Wallet'},
]

// ─── Target user lookup result ────────────────────────────────────────────────
interface LookupResult {
  userId: string
  username: string
  displayName: string
  walletAccounts: { id: string; name: string; type: string }[]
}

interface AttachmentState {
  url?: string
  path?: string
  type?: 'image' | 'pdf'
  size?: number
  localFile?: File
}

interface AttachmentUploadResponse {
  url: string
  path: string | null
  type: 'image' | 'pdf'
  size: number
}

const ALLOWED_ATTACHMENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
const MAX_ATTACHMENT_SIZE = 6 * 1024 * 1024

function getEditableTags(transaction?: Transaction) {
  return transaction?.tags?.filter((tag) => tag !== 'credit_card_payment' && !tag.startsWith('cc_')) || []
}

export function TransactionModal({ transaction, defaultType = 'expense', onClose }: Props) {
  const { addTransaction, updateTransaction, allTransactions, loading: transactionsLoading, error: transactionsError } = useTransactions()
  const { data: categories, loading: catsLoading } = useApiList<Category>('/api/categories')

  // When editing a credit_expense, treat it as 'expense' type so tabs & category filter work correctly
  const [type,        setType       ] = useState<TransactionType>(
    transaction?.type === 'credit_expense' ? 'expense' : (transaction?.type || defaultType)
  )
  const [amount,      setAmount     ] = useState(
    transaction?.amount ? parseInt(transaction.amount.toString(), 10).toLocaleString('id-ID') : ''
  )
  const [categoryId,  setCategoryId ] = useState(transaction?.categoryId || '')
  const [splitEnabled, setSplitEnabled] = useState(false)
  const [splitParts, setSplitParts] = useState([{ categoryId: '', amount: '' }, { categoryId: '', amount: '' }])
  const [description, setDescription] = useState(transaction?.description || '')
  const [date,        setDate       ] = useState(transaction?.date || todayDateKey())
  const [saving,      setSaving     ] = useState(false)
  const [attachment, setAttachment] = useState<AttachmentState>({
    url: transaction?.attachmentUrl,
    path: transaction?.attachmentPath,
    type: transaction?.attachmentType,
    size: transaction?.attachmentSize,
  })
  const [uploadingAttachment, setUploadingAttachment] = useState(false)
  const [showLightbox, setShowLightbox] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [tags, setTags] = useState<string[]>(getEditableTags(transaction))
  const [tagInputValue, setTagInputValue] = useState('')
  const { data: recentTags } = useApiList<{ tag: string; count: number }>('/api/tags/recent', { refreshMs: 60000 })

  // Wallet selection
  const [wallet,            setWallet           ] = useState<WalletType>(transaction?.wallet   || 'cash')
  const [toWallet,          setToWallet         ] = useState<WalletType>(transaction?.toWallet || 'bank')
  const [walletAccountId,   setWalletAccountId  ] = useState<string>(transaction?.walletAccountId   || '')
  const [toWalletAccountId, setToWalletAccountId] = useState<string>(transaction?.toWalletAccountId || '')

  // ── Credit card state ──────────────────────────────────────────────────────
  // Initialize from existing transaction so edit mode shows correct payment method & card.
  // Also used for CC payment edits: creditCardId = the card being paid.
  const [paymentMethod, setPaymentMethod] = useState<'wallet' | 'credit_card'>(
    transaction?.paymentMethod === 'credit_card' || transaction?.type === 'credit_expense'
      ? 'credit_card'
      : 'wallet'
  )
  const [creditCardId, setCreditCardId] = useState<string>(transaction?.creditCardId || '')

  const { data: creditCards } = useApiList<CreditCard>('/api/credit-cards')

  // Transfer mode: 'internal' = between own wallets, 'external' = to another user
  const [transferMode, setTransferMode] = useState<'internal' | 'external'>('internal')

  // External transfer state
  const [lookupUsername,  setLookupUsername ] = useState('')
  const [lookupResult,    setLookupResult   ] = useState<LookupResult | null>(null)
  const [lookupError,     setLookupError    ] = useState('')
  const [lookupLoading,   setLookupLoading  ] = useState(false)
  const [toExtAccountId,  setToExtAccountId ] = useState('')
  const [toExtWalletType, setToExtWalletType] = useState('')
  const externalRequestIdRef = useRef(crypto.randomUUID())
  // Idempotency key for the regular add flow — the modal is mounted per open,
  // so this is fresh per intent and replayed on any retry of that intent.
  const addRequestIdRef = useRef(crypto.randomUUID())
  const recurringRequestIdRef = useRef(crypto.randomUUID())
  const createdTransactionIdRef = useRef('')
  const [acknowledgedDuplicate, setAcknowledgedDuplicate] = useState('')
  const lookupDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (attachment.url?.startsWith('blob:')) URL.revokeObjectURL(attachment.url)
    }
  }, [attachment.url])

  // Recurring transaction toggle
  const [isRecurring,        setIsRecurring       ] = useState(false)
  const [recurringFrequency, setRecurringFrequency] = useState<RecurringFrequency>('monthly')

  // All wallet accounts from the API
  const [walletAccounts, setWalletAccounts] = useState<WalletAccount[]>([])
  useEffect(() => {
    fetch('/api/wallet-accounts').then((r) => r.json()).then((j) => {
      if (j.success) setWalletAccounts(j.data || [])
    })
  }, [])

  const bankAccounts    = walletAccounts.filter((a) => a.type === 'bank')
  const ewalletAccounts = walletAccounts.filter((a) => a.type === 'ewallet')

  const handleSetWallet   = (w: WalletType) => { setWallet(w);   setWalletAccountId('') }
  const handleSetToWallet = (w: WalletType) => { setToWallet(w); setToWalletAccountId('') }

  // Auto-categorize on description change
  const handleDescriptionChange = (val: string) => {
    setDescription(capitalizeWords(val))
  }

  const filteredCategories = categories.filter(
    (c) => c.type === type || (type === 'transfer' && c.type === 'expense')
  )
  const isEdit      = !!transaction
  // Detect if we're editing a credit card payment (type=transfer + credit_card_payment tag)
  // So we can show a dedicated "Dari Wallet → Kartu Kredit" UI instead of the generic transfer form
  const isCCPaymentEdit = isEdit && !!transaction && isCreditCardPayment(transaction)
  const activeColor = TABS.find((t) => t.type === type)?.color || 'var(--accent)'

  const handleAmountChange = (val: string) => {
    const numeric = val.replace(/\D/g, '')
    if (!numeric) { setAmount(''); return }
    setAmount(parseInt(numeric, 10).toLocaleString('id-ID'))
  }
  const getRawAmount = () => parseFloat(amount.replace(/\./g, '').replace(',', '.')) || 0
  const isSplit = !isEdit && type === 'expense' && splitEnabled
  const splitPayload = splitParts.map(part => ({ categoryId: part.categoryId, amount: Number(part.amount) }))
  const splitTotal = splitPayload.reduce((sum, part) => sum + part.amount, 0)
  // shortcut: advisory check uses loaded history; chat/import and cross-device races need a server check if expanded.
  const duplicate = !isEdit ? findDuplicateTransaction(allTransactions, {
    type, amount: getRawAmount(), date, description, wallet, walletAccountId,
    paymentMethod: type === 'expense' ? paymentMethod : 'wallet', creditCardId,
  }, createdTransactionIdRef.current) : undefined
  const duplicateKey = duplicate ? JSON.stringify([duplicate.id, type, amount, date, description, wallet, walletAccountId, paymentMethod, creditCardId]) : ''
  const duplicateAcknowledged = !!duplicateKey && acknowledgedDuplicate === duplicateKey

  const handlePickFile = () => fileInputRef.current?.click()

  const uploadAttachment = async (file: File, txId: string) => {
    setUploadingAttachment(true)
    try {
      const formData = new FormData()
      formData.append('file', file)

      const res = await fetch(`/api/transactions/${txId}/attachment`, { method: 'POST', body: formData })
      const json = await res.json()
      if (!json.success) throw new Error(json.error || 'Gagal upload struk')

      const data = json.data as AttachmentUploadResponse
      setAttachment({
        url: data.url,
        path: data.path || undefined,
        type: data.type,
        size: data.size,
      })
      toast.success('Struk tersimpan ✓')
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Gagal upload struk')
    } finally {
      setUploadingAttachment(false)
    }
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (file.size > MAX_ATTACHMENT_SIZE) {
      toast.error('Ukuran maksimal 6 MB')
      return
    }
    if (!ALLOWED_ATTACHMENT_TYPES.includes(file.type)) {
      toast.error('Format harus JPG/PNG/WEBP/PDF')
      return
    }

    if (isEdit && transaction) {
      await uploadAttachment(file, transaction.id)
      return
    }

    const localUrl = URL.createObjectURL(file)
    setAttachment({
      url: localUrl,
      type: file.type === 'application/pdf' ? 'pdf' : 'image',
      size: file.size,
      localFile: file,
    })
  }

  const handleRemoveAttachment = async () => {
    if (isEdit && transaction && attachment.url) {
      setUploadingAttachment(true)
      try {
        const res = await fetch(`/api/transactions/${transaction.id}/attachment`, { method: 'DELETE' })
        const json = await res.json()
        if (!json.success) throw new Error(json.error || 'Gagal hapus struk')
        setAttachment({})
        toast.success('Struk dihapus')
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : 'Gagal hapus struk')
      } finally {
        setUploadingAttachment(false)
      }
      return
    }

    if (attachment.url?.startsWith('blob:')) URL.revokeObjectURL(attachment.url)
    setAttachment({})
  }

  const addTag = (raw: string) => {
    const clean = raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
    if (!clean) return
    if (clean.length > 20) {
      toast.error('Tag maksimal 20 karakter')
      return
    }
    if (tags.length >= 8) {
      toast.error('Maksimal 8 tag')
      return
    }
    if (tags.includes(clean)) {
      setTagInputValue('')
      return
    }
    setTags((prev) => [...prev, clean])
    setTagInputValue('')
  }

  const removeTag = (tag: string) => setTags((prev) => prev.filter((item) => item !== tag))

  const handleTagInputKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === ' ') {
      event.preventDefault()
      if (tagInputValue) addTag(tagInputValue)
    } else if (event.key === 'Backspace' && !tagInputValue && tags.length) {
      setTags((prev) => prev.slice(0, -1))
    }
  }

  const getAccountsFor = (w: WalletType) => {
    if (w === 'bank')    return bankAccounts
    if (w === 'ewallet') return ewalletAccounts
    return []
  }

  // ── Username lookup with debounce ──────────────────────────────────────────
  const doLookup = useCallback(async (username: string) => {
    if (!username || username.length < 2) {
      setLookupResult(null); setLookupError(''); return
    }
    setLookupLoading(true); setLookupError(''); setLookupResult(null)
    setToExtAccountId(''); setToExtWalletType('')
    try {
      const res  = await fetch(`/api/users/lookup?username=${encodeURIComponent(username)}`)
      const json = await res.json()
      if (!json.success) { setLookupError(json.error || 'User tidak ditemukan'); return }
      setLookupResult(json.data)
      if (json.data.walletAccounts.length === 0) setLookupError('User ini belum punya akun bank/ewallet terdaftar')
    } catch {
      setLookupError('Gagal mencari user')
    } finally {
      setLookupLoading(false)
    }
  }, [])

  const handleLookupChange = (val: string) => {
    const clean = val.replace(/\s/g, '').replace('@', '')
    setLookupUsername(clean)
    if (lookupDebounceRef.current) clearTimeout(lookupDebounceRef.current)
    lookupDebounceRef.current = setTimeout(() => doLookup(clean), 600)
  }

  // ── WalletPicker (reusable inner component) ────────────────────────────────
  const WalletPicker = ({
    label, selected, onSelect, selectedAccount, onSelectAccount, accentColor = activeColor,
  }: {
    label: string; selected: WalletType; onSelect: (w: WalletType) => void
    selectedAccount: string; onSelectAccount: (id: string) => void; accentColor?: string
  }) => {
    const subAccounts = getAccountsFor(selected)
    return (
      <div>
        <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>{label}</label>
        <div className="flex gap-2 mb-2">
          {WALLET_TYPES.map((w) => (
            <button key={w.value} onClick={() => {
              haptics.select()
              onSelect(w.value)
            }}
              className="flex-1 flex flex-col items-center py-2.5 rounded-xl text-xs transition-all"
              style={{
                background: selected === w.value ? `${accentColor}20` : 'var(--surface-btn)',
                border:    `1px solid ${selected === w.value ? accentColor + '50' : 'rgba(34,197,94,0.15)'}`,
                color:      selected === w.value ? accentColor : 'var(--text-secondary)',
              }}>
              <span className="text-base mb-0.5">{w.icon}</span>
              <span className="text-[9px]">{w.label}</span>
            </button>
          ))}
        </div>
        {subAccounts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {subAccounts.map((acc) => (
              <button key={acc.id}
                onClick={() => {
                  haptics.select()
                  onSelectAccount(selectedAccount === acc.id ? '' : acc.id)
                }}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1"
                style={{
                  background: selectedAccount === acc.id ? `${accentColor}25` : 'var(--surface-btn)',
                  border:    `1px solid ${selectedAccount === acc.id ? accentColor + '60' : 'rgba(34,197,94,0.12)'}`,
                  color:      selectedAccount === acc.id ? accentColor : 'var(--text-secondary)',
                }}>
                {selectedAccount === acc.id && <span style={{ fontSize: 9 }}>✓</span>}
                {acc.name}
              </button>
            ))}
          </div>
        )}
        {(selected === 'bank' || selected === 'ewallet') && subAccounts.length === 0 && (
          <p className="text-[10px] mt-1" style={{ color: 'var(--text-muted)' }}>
            Tambah akun di Pengaturan untuk tracking lebih detail
          </p>
        )}
      </div>
    )
  }

  // ── Save handlers ──────────────────────────────────────────────────────────
  const handleSaveExternal = async () => {
    const raw = getRawAmount()
    if (!raw || raw <= 0)    { toast.error('Masukkan jumlah yang valid'); return }
    if (!lookupResult)       { toast.error('Cari username tujuan dulu');  return }
    if (!toExtAccountId)     { toast.error('Pilih akun tujuan penerima'); return }

    setSaving(true)
    try {
      const res  = await fetch('/api/transfers/external', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: externalRequestIdRef.current,
          amount: raw,
          fromWallet: wallet,
          fromWalletAccountId: walletAccountId || undefined,
          toUserId: lookupResult.userId,
          toUserName: lookupResult.username,
          toWalletAccountId: toExtAccountId,
          toWalletType: toExtWalletType,
          date,
          description: description || `Transfer ke @${lookupResult.username}`,
        }),
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error)

      toast.success(`✓ Transfer ke @${lookupResult.username} berhasil!`)
      onClose()
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal transfer'
      // Show saldo info in error
      if (msg.includes('Saldo tidak cukup')) toast.error(msg, { duration: 5000 })
      else toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  const handleSave = async () => {
    if (type === 'transfer' && transferMode === 'external') {
      await handleSaveExternal(); return
    }

    const raw = getRawAmount()
    if (!raw || raw <= 0) { toast.error('Masukkan jumlah yang valid'); return }
    if (!categoryId && type !== 'transfer' && !isSplit) { toast.error('Pilih kategori'); return }
    if (isSplit && (isRecurring || splitPayload.some(part => !part.categoryId || !Number.isSafeInteger(part.amount) || part.amount <= 0) || splitTotal !== raw)) {
      toast.error('Isi kategori dan nominal tiap bagian; total split harus sama, tanpa pengulangan.'); return
    }
    if (!isEdit && duplicate && !duplicateAcknowledged) {
      toast.error('Ada transaksi mirip. Periksa peringatan sebelum menyimpan.'); return
    }

    // CC payment edit: validate target card is selected
    if (isCCPaymentEdit) {
      if (!creditCardId) { toast.error('Pilih kartu kredit tujuan'); return }
    }

    if (type === 'transfer' && !isCCPaymentEdit) {
      const sameAccountId = walletAccountId && toWalletAccountId && walletAccountId === toWalletAccountId
      if (wallet === toWallet && !walletAccountId && !toWalletAccountId) {
        toast.error('Pilih akun yang berbeda untuk transfer'); return
      }
      if (sameAccountId) {
        toast.error('Akun asal dan tujuan tidak boleh sama'); return
      }
    }

    // Validate credit card selection
    // On edit, skip limit check — the original purchase already consumed the limit.
    // The PATCH API handles limit delta correctly.
    if (type === 'expense' && paymentMethod === 'credit_card') {
      if (!creditCardId) { toast.error('Pilih kartu kredit'); return }
      const card = creditCards.find((c) => c.id === creditCardId)
      if (!card) { toast.error('Kartu kredit tidak ditemukan'); return }
      if (!isEdit) {
        const remaining = card.limit - card.used
        if (raw > remaining) {
          toast.error(`Melebihi sisa limit. Sisa: Rp ${remaining.toLocaleString('id-ID')}`)
          return
        }
      }
    }

    setSaving(true)
    try {
      const isCreditCard = type === 'expense' && paymentMethod === 'credit_card'
      const targetCard   = creditCards.find((c) => c.id === creditCardId)

      const data = isCCPaymentEdit
        // ── CC payment edit: preserve transfer type + update source wallet & target card ──
        ? {
            type:            'transfer' as const,
            amount:          raw,
            categoryId:      'credit_card_payment',
            description:     description ? capitalizeWords(description) : `Bayar ${targetCard?.name || 'Kartu Kredit'}`,
            date,
            wallet,
            walletAccountId: walletAccountId || null,
            creditCardId,
            creditCardName:  targetCard?.name,
            tags:            ['credit_card_payment', `cc_${creditCardId}`],
            paymentMethod:   'wallet' as const,
          }
        // ── Regular expense / income / transfer ────────────────────────────────
        : {
            type, amount: raw,
            categoryId:        isSplit ? splitPayload[0].categoryId : categoryId || 'transfer',
            ...(isSplit && { splits: splitPayload }),
            description:       description ? capitalizeWords(description) : '',
            date, wallet,
            toWallet:          type === 'transfer' ? toWallet           : undefined,
            walletAccountId:   isCreditCard ? null : (walletAccountId || null),
            toWalletAccountId: type === 'transfer' ? (toWalletAccountId || null) : null,
            // ── Credit card fields ────────────────────────────────────────────
            paymentMethod:     (isCreditCard ? 'credit_card' : 'wallet') as 'wallet' | 'credit_card',
            creditCardId:      isCreditCard ? creditCardId  : undefined,
            creditCardName:    isCreditCard ? targetCard?.name : undefined,
            tags:              tags.length > 0 ? tags : undefined,
          }
      let result
      if (isEdit) result = await updateTransaction(transaction.id, data)
      else {
        result = await addTransaction({ ...data, requestId: addRequestIdRef.current } as Partial<Transaction> & { requestId: string })
        if (result?.id) createdTransactionIdRef.current = result.id
      }

      if (!isEdit && attachment.localFile && result?.id) {
        await uploadAttachment(attachment.localFile, result.id)
      }

      // Learn category mapping from description if user selected a category
      if (!isEdit && !isSplit && description && categoryId && type !== 'transfer') {
        const catName = categories.find((c) => c.id === categoryId)?.name
        if (catName) learnCategoryMapping(description.toLowerCase().split(' ')[0], catName)
      }

      // Save recurring transaction if toggled
      if (!isEdit && isRecurring && type !== 'transfer' && categoryId) {
        const cat = categories.find((c) => c.id === categoryId)
        const recurringResponse = await fetch('/api/recurring-transactions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type, amount: raw,
            categoryId, categoryName: cat?.name, categoryIcon: cat?.icon,
            wallet, walletAccountId: walletAccountId || undefined,
            paymentMethod: isCreditCard ? 'credit_card' : 'wallet',
            creditCardId: isCreditCard ? creditCardId : undefined,
            creditCardName: isCreditCard ? targetCard?.name : undefined,
            description: description || '',
            frequency: recurringFrequency,
            requestId: recurringRequestIdRef.current,
          }),
        })
        const recurringResult = await recurringResponse.json()
        if (!recurringResponse.ok || !recurringResult.success) {
          toast.error(recurringResult.error || 'Transaksi tersimpan, tetapi jadwal berulang belum dibuat')
          return
        }
        recurringRequestIdRef.current = crypto.randomUUID()
        toast.success('Transaksi berulang dibuat! 🔁')
      }

      onClose(result)
    } catch {
      // Error toast already shown by the hook — keep the modal open so the
      // user can retry without losing the form (matches the add-flow behavior).
    } finally {
      setSaving(false)
    }
  }

  // ── External transfer receiver account picker ──────────────────────────────
  const ExtAccountPicker = () => {
    if (!lookupResult) return null
    const { walletAccounts: extAccounts } = lookupResult
    if (extAccounts.length === 0) return null

    return (
      <div>
        <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
          Akun Tujuan @{lookupResult.username}
        </label>
        <div className="flex flex-wrap gap-1.5">
          {extAccounts.map((acc) => (
            <button key={acc.id}
              onClick={() => { setToExtAccountId(acc.id); setToExtWalletType(acc.type) }}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium transition-all"
              style={{
                background: toExtAccountId === acc.id ? 'rgba(34,197,94,0.15)' : 'var(--surface-btn)',
                border: `1px solid ${toExtAccountId === acc.id ? 'rgba(34,197,94,0.30)' : 'rgba(34,197,94,0.15)'}`,
                color: toExtAccountId === acc.id ? 'var(--accent)' : 'var(--text-secondary)',
              }}>
              <span>{acc.type === 'bank' ? '🏦' : '📱'}</span>
              {acc.name}
              {toExtAccountId === acc.id && <CheckCircle2 size={11} color="var(--accent)" />}
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="absolute inset-0"
          style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)' }}
          onClick={() => onClose()}
        />
        <motion.div
          initial={{ y: '100%', opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: '100%', opacity: 0 }}
          transition={{ type: 'spring', damping: 30, stiffness: 350 }}
          className="relative w-full max-w-md mx-auto rounded-t-3xl sm:rounded-3xl"
          style={{ background: 'var(--surface-modal)', border: '1px solid var(--border)', maxHeight: '92dvh', overflowY: 'auto' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="drag-indicator mt-3 sm:hidden" />

          {/* Header */}
          <div className="flex items-center justify-between px-5 py-4">
            <h2 className="font-display font-bold text-lg" style={{ color: 'var(--text-primary)' }}>
              {isCCPaymentEdit ? 'Edit Bayar Kartu Kredit' : isEdit ? 'Edit Transaksi' : 'Tambah Transaksi'}
            </h2>
            <button onClick={() => onClose()}
              className="w-9 h-9 rounded-full flex items-center justify-center"
              style={{ background: 'var(--surface-close)', color: 'var(--text-secondary)' }}>
              <X size={18} />
            </button>
          </div>

          {/* Type tabs — hidden for CC payment edits (type is locked to Transfer) */}
          {isCCPaymentEdit ? (
            /* Locked type badge for CC payment — type cannot be changed */
            <div className="flex gap-2 px-5 mb-5">
              <div
                className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-medium"
                style={{
                  background: 'rgba(34,197,94,0.12)',
                  border: '1px solid rgba(34,197,94,0.35)',
                  color: 'var(--accent)',
                }}
              >
                <ArrowLeftRight size={16} />
                <span>Bayar Kartu Kredit</span>
              </div>
            </div>
          ) : (
            <div className="flex gap-2 px-5 mb-5">
              {TABS.map((tab) => (
                <button key={tab.type}
                  onClick={() => { setType(tab.type); setCategoryId(''); setTransferMode('internal') }}
                  className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-sm font-medium"
                  style={{
                    background: type === tab.type ? `${tab.color}20` : 'var(--surface-btn-sm)',
                    color:      type === tab.type ? tab.color         : 'var(--text-muted)',
                    border:    `1px solid ${type === tab.type ? tab.color + '50' : 'var(--border)'}`,
                  }}>
                  {tab.icon}<span>{tab.label}</span>
                </button>
              ))}
            </div>
          )}

          <div className="px-5 pb-7 space-y-5">
            {/* Amount */}
            <div>
              <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>Jumlah (Rp)</label>
              <div className="relative flex items-center">
                <span className="absolute left-3 text-sm font-bold select-none pointer-events-none" style={{ color: activeColor }}>
                  Rp
                </span>
                <input type="text" inputMode="numeric" className="input-glass text-lg font-bold"
                  style={{ paddingLeft: '3rem', color: activeColor }}
                  placeholder="0" value={amount}
                  onChange={(e) => handleAmountChange(e.target.value)}
                />
              </div>
            </div>

            {/* Description — moved below amount */}
            <div>
              <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                Keterangan
                <span className="ml-1 text-[9px] font-normal px-1.5 py-0.5 rounded-full"
                  style={{ background: 'rgba(34,197,94,0.10)', color: 'var(--accent)' }}>opsional</span>
              </label>
              <input type="text" className="input-glass text-sm" placeholder="Catatan transaksi"
                value={description} onChange={(e) => handleDescriptionChange(e.target.value)} />
            </div>

            {/* Category — skip for transfer and CC payment edits */}
            {!isCCPaymentEdit && (
              <div>
                <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                  Tag
                  <span className="ml-1 text-[9px] font-normal px-1.5 py-0.5 rounded-full"
                    style={{ background: 'var(--accent-dim)', color: 'var(--accent)' }}>opsional</span>
                </label>
                <div
                  className="flex min-h-[44px] flex-wrap gap-1.5 rounded-xl p-2"
                  style={{ background: 'var(--surface-btn)', border: '1px solid var(--border)' }}
                >
                  {tags.map((tag) => (
                    <span key={tag}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold"
                      style={{ background: 'var(--accent-dim)', color: 'var(--accent)' }}>
                      #{tag}
                      <button
                        type="button"
                        aria-label={`Hapus tag ${tag}`}
                        onClick={() => removeTag(tag)}
                        className="opacity-70 hover:opacity-100"
                      >
                        <X size={10} strokeWidth={2.5} />
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    value={tagInputValue}
                    onChange={(event) => setTagInputValue(event.target.value)}
                    onKeyDown={handleTagInputKey}
                    onBlur={() => { if (tagInputValue) addTag(tagInputValue) }}
                    placeholder={tags.length === 0 ? 'kerja, kopi, ...' : ''}
                    className="min-w-[100px] flex-1 bg-transparent text-sm outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                </div>

                {recentTags.length > 0 && tags.length < 8 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Sering dipakai:</span>
                    {recentTags
                      .filter((recent) => !tags.includes(recent.tag))
                      .slice(0, 8)
                      .map((recent) => (
                        <button
                          key={recent.tag}
                          type="button"
                          onClick={() => addTag(recent.tag)}
                          className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                          style={{ background: 'var(--surface-btn)', color: 'var(--text-secondary)' }}
                        >
                          #{recent.tag}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                Struk / Bukti
                <span className="ml-1 text-[9px] font-normal px-1.5 py-0.5 rounded-full"
                  style={{ background: 'var(--accent-dim)', color: 'var(--accent)' }}>opsional</span>
              </label>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                capture="environment"
                onChange={handleFileChange}
                style={{ display: 'none' }}
              />

              {attachment.url ? (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowLightbox(true)}
                    className="relative h-20 w-20 flex-shrink-0 overflow-hidden rounded-xl"
                    style={{ border: '1px solid var(--border)' }}
                  >
                    {attachment.type === 'pdf' ? (
                      <div className="flex h-full w-full flex-col items-center justify-center"
                        style={{ background: 'var(--surface-2)' }}>
                        <FileText size={24} style={{ color: 'var(--accent)' }} />
                        <span className="mt-1 text-[9px] font-bold" style={{ color: 'var(--text-muted)' }}>
                          PDF
                        </span>
                      </div>
                    ) : (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={attachment.url} alt="Struk" className="h-full w-full object-cover" />
                    )}
                    {uploadingAttachment && (
                      <div className="absolute inset-0 flex items-center justify-center"
                        style={{ background: 'rgba(0,0,0,0.45)' }}>
                        <div className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                      </div>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveAttachment}
                    disabled={uploadingAttachment}
                    className="flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-semibold"
                    style={{
                      background: 'var(--red-dim)',
                      color: 'var(--red)',
                      border: '1px solid rgba(248,113,113,0.25)',
                      opacity: uploadingAttachment ? 0.7 : 1,
                    }}
                  >
                    <X size={13} /> Hapus
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handlePickFile}
                  className="flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold transition-all"
                  style={{
                    background: 'var(--accent-dim)',
                    color: 'var(--accent)',
                    border: '1px dashed var(--border-hover)',
                  }}
                >
                  <Camera size={16} /> Tambah Foto / PDF
                </button>
              )}
            </div>

            {showLightbox && attachment.url && (
              <AttachmentLightbox
                url={attachment.url}
                type={attachment.type || 'image'}
                onClose={() => setShowLightbox(false)}
              />
            )}

            {type !== 'transfer' && !isCCPaymentEdit && (
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Kategori {filteredCategories.length === 0 && !catsLoading && (
                      <span style={{ color: 'var(--red)', fontWeight: 400 }}> — tambah di Pengaturan</span>
                    )}
                  </label>
                  <SmartCategorySuggestions
                    description={description}
                    type={type}
                    categories={categories}
                    selectedCategoryId={categoryId}
                    onSelect={(id, name) => {
                      setCategoryId(id)
                      toast.success(`Kategori: ${name}`)
                    }}
                  />
                </div>
                {catsLoading ? (
                  <div className="grid grid-cols-4 gap-2">
                    {[...Array(8)].map((_, i) => <SkeletonCard key={i} className="rounded-xl" style={{ height: 64 }} />)}
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-4 gap-2">
                      {filteredCategories.slice(0, 8).map((cat) => (
                        <button key={cat.id} onClick={() => setCategoryId(cat.id)}
                          className="flex flex-col items-center gap-1 p-2 rounded-xl transition-all"
                          style={{
                            background: categoryId === cat.id ? `${cat.color}25` : 'var(--surface-btn)',
                            border:    `1px solid ${categoryId === cat.id ? cat.color + '70' : 'rgba(34,197,94,0.15)'}`,
                          }}>
                          <span className="text-xl">{cat.icon}</span>
                          <span className="text-[9px] text-center leading-tight truncate w-full"
                            style={{ color: categoryId === cat.id ? cat.color : 'var(--text-secondary)' }}>
                            {cat.name}
                          </span>
                        </button>
                      ))}
                    </div>
                    {filteredCategories.length > 8 && (
                      <select className="input-glass mt-2 text-sm" value={categoryId}
                        onChange={(e) => setCategoryId(e.target.value)}>
                        <option value="">-- Kategori lainnya --</option>
                        {filteredCategories.map((c) => (
                          <option key={c.id} value={c.id}>{c.icon} {c.name}</option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </div>
            )}

            {/* ── TRANSFER MODE TOGGLE — hidden for CC payment edits ────────── */}
            {type === 'transfer' && !isEdit && !isCCPaymentEdit && (
              <div>
                <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                  Jenis Transfer
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { value: 'internal' as const, icon: '🔄', label: 'Wallet Sendiri', desc: 'Antar dompetmu' },
                    { value: 'external' as const, icon: '👤', label: 'Ke User Lain',   desc: 'Kirim ke pengguna' },
                  ].map((m) => (
                    <button key={m.value}
                      onClick={() => setTransferMode(m.value)}
                      className="py-3 px-3 rounded-xl text-left transition-all"
                      style={{
                        background: transferMode === m.value ? 'rgba(99,179,237,0.15)' : 'var(--surface-btn)',
                        border: `1px solid ${transferMode === m.value ? 'rgba(99,179,237,0.5)' : 'var(--border)'}`,
                      }}>
                      <div className="flex items-center gap-2 mb-0.5">
                        <span className="text-base">{m.icon}</span>
                        <p className="text-xs font-bold" style={{ color: transferMode === m.value ? 'var(--blue)' : 'var(--text-primary)' }}>
                          {m.label}
                        </p>
                      </div>
                      <p className="text-[10px] ml-6" style={{ color: 'var(--text-muted)' }}>{m.desc}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* ── PAYMENT METHOD (expenses only, not CC payment edits) ────────── */}
            {type === 'expense' && !isCCPaymentEdit && (
              <div>
                <label className="text-xs mb-2 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                  METODE BAYAR
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { value: 'wallet'      as const, icon: '👛', label: 'Dompet / Bank' },
                    { value: 'credit_card' as const, icon: '💳', label: 'Kartu Kredit'  },
                  ].map((m) => (
                    <button
                      key={m.value}
                      onClick={() => { setPaymentMethod(m.value); setCreditCardId('') }}
                      className="py-2.5 px-3 rounded-xl text-left transition-all"
                      style={{
                        background: paymentMethod === m.value ? 'rgba(34,197,94,0.12)' : 'var(--surface-btn)',
                        border: `1px solid ${paymentMethod === m.value ? 'rgba(34,197,94,0.35)' : 'var(--border)'}`,
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-base">{m.icon}</span>
                        <p className="text-xs font-semibold"
                          style={{ color: paymentMethod === m.value ? 'var(--accent)' : 'var(--text-primary)' }}>
                          {m.label}
                        </p>
                      </div>
                    </button>
                  ))}
                </div>

                {paymentMethod === 'credit_card' && (
                  <div className="mt-3">
                    {creditCards.length === 0 ? (
                      <p className="text-xs py-2 text-center" style={{ color: 'var(--text-muted)' }}>
                        Belum ada kartu kredit. Tambah di halaman{' '}
                        <a href="/akun?tab=kredit" style={{ color: 'var(--accent)' }}>Kartu Kredit</a>.
                      </p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {creditCards.map((card) => {
                          const remaining = card.limit - card.used
                          const pct       = card.limit > 0 ? (card.used / card.limit) * 100 : 0
                          const barColor  = pct >= 80 ? '#ef4444' : pct >= 50 ? '#f59e0b' : '#22c55e'
                          return (
                            <button
                              key={card.id}
                              onClick={() => setCreditCardId(card.id)}
                              className="p-3 rounded-xl text-left transition-all"
                              style={{
                                background: creditCardId === card.id ? 'rgba(34,197,94,0.10)' : 'var(--surface-btn)',
                                border: `1px solid ${creditCardId === card.id ? 'rgba(34,197,94,0.30)' : 'var(--border)'}`,
                              }}
                            >
                              <div className="flex items-center justify-between mb-1">
                                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                                  {card.name}
                                </p>
                                {creditCardId === card.id && (
                                  <span className="text-xs font-bold" style={{ color: 'var(--accent)' }}>✓</span>
                                )}
                              </div>
                              <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                <span>Sisa: <b style={{ color: barColor }}>Rp {remaining.toLocaleString('id-ID')}</b></span>
                                <span>{pct.toFixed(0)}% terpakai</span>
                              </div>
                              <div className="mt-1.5 h-1 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,0.07)' }}>
                                <div className="h-full rounded-full" style={{ width: `${Math.min(pct, 100)}%`, background: barColor }} />
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ── WALLET / TRANSFER SECTION ────────────────────────────────── */}
            {isCCPaymentEdit ? (
              /* ── CC PAYMENT EDIT: Dari Wallet → Kartu Kredit ─────────────── */
              <div className="space-y-4">
                {/* Source wallet (editable) */}
                <WalletPicker
                  label="Dari Wallet"
                  selected={wallet}
                  onSelect={handleSetWallet}
                  selectedAccount={walletAccountId}
                  onSelectAccount={setWalletAccountId}
                  accentColor="var(--red)"
                />

                {/* Arrow */}
                <div className="flex items-center gap-3">
                  <div className="flex-1 h-px" style={{ background: 'var(--border)' }} />
                  <span className="text-xs px-2 py-0.5 rounded-full font-medium"
                    style={{ background: 'rgba(34,197,94,0.12)', color: 'var(--accent)' }}>
                    ↓ bayar ke
                  </span>
                  <div className="flex-1 h-px" style={{ background: 'var(--border)' }} />
                </div>

                {/* Destination: locked to credit card */}
                <div>
                  <label className="text-xs mb-2 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                    KE KARTU KREDIT
                  </label>
                  {creditCards.length === 0 ? (
                    <p className="text-xs py-2" style={{ color: 'var(--text-muted)' }}>
                      Tidak ada kartu kredit
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {creditCards.map((card) => {
                        const pct      = card.limit > 0 ? (card.used / card.limit) * 100 : 0
                        const barColor = pct >= 80 ? '#ef4444' : pct >= 50 ? '#f59e0b' : '#22c55e'
                        const selected = creditCardId === card.id
                        return (
                          <button
                            key={card.id}
                            onClick={() => setCreditCardId(card.id)}
                            className="p-3 rounded-xl text-left transition-all"
                            style={{
                              background: selected ? 'rgba(34,197,94,0.10)' : 'var(--surface-btn)',
                              border: `1px solid ${selected ? 'rgba(34,197,94,0.30)' : 'var(--border)'}`,
                            }}
                          >
                            <div className="flex items-center justify-between mb-1">
                              <div className="flex items-center gap-2">
                                <span className="text-base">💳</span>
                                <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                                  {card.name}
                                </p>
                              </div>
                              {selected && (
                                <span className="text-xs font-bold" style={{ color: 'var(--accent)' }}>✓</span>
                              )}
                            </div>
                            <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              <span>Tagihan: <b style={{ color: barColor }}>Rp {card.used.toLocaleString('id-ID')}</b></span>
                              <span>{pct.toFixed(0)}% terpakai</span>
                            </div>
                            <div className="mt-1.5 h-1 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,0.07)' }}>
                              <div className="h-full rounded-full" style={{ width: `${Math.min(pct, 100)}%`, background: barColor }} />
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : type !== 'transfer' ? (
              !(type === 'expense' && paymentMethod === 'credit_card') && <WalletPicker
                label="Wallet"
                selected={wallet}
                onSelect={handleSetWallet}
                selectedAccount={walletAccountId}
                onSelectAccount={setWalletAccountId}
                accentColor={activeColor}
              />
            ) : transferMode === 'internal' ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <WalletPicker
                    label="Dari Wallet"
                    selected={wallet}
                    onSelect={handleSetWallet}
                    selectedAccount={walletAccountId}
                    onSelectAccount={setWalletAccountId}
                    accentColor="var(--red)"
                  />
                  <div className="flex items-center justify-center pt-5">
                    <ChevronRight size={18} style={{ color: 'var(--text-muted)' }} />
                  </div>
                </div>
                <WalletPicker
                  label="Ke Wallet"
                  selected={toWallet}
                  onSelect={handleSetToWallet}
                  selectedAccount={toWalletAccountId}
                  onSelectAccount={setToWalletAccountId}
                  accentColor="var(--accent)"
                />
              </>
            ) : (
              /* ── EXTERNAL TRANSFER SECTION ─────────────────────────────── */
              <div className="space-y-4">
                {/* Source wallet (sender) */}
                <WalletPicker
                  label="Dari Wallet Kamu"
                  selected={wallet}
                  onSelect={handleSetWallet}
                  selectedAccount={walletAccountId}
                  onSelectAccount={setWalletAccountId}
                  accentColor="var(--red)"
                />

                {/* Divider */}
                <div className="flex items-center gap-3">
                  <div className="flex-1 h-px" style={{ background: 'var(--border)' }} />
                  <span className="text-xs px-2 py-0.5 rounded-full font-medium"
                    style={{ background: 'rgba(99,179,237,0.12)', color: 'var(--blue)' }}>
                    ↓ kirim ke
                  </span>
                  <div className="flex-1 h-px" style={{ background: 'var(--border)' }} />
                </div>

                {/* Username search */}
                <div>
                  <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Username Tujuan
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm select-none pointer-events-none"
                      style={{ color: 'var(--text-muted)' }}>@</span>
                    <input
                      type="text" className="input-glass"
                      style={{ paddingLeft: '1.75rem', paddingRight: '2.5rem' }}
                      placeholder="username"
                      value={lookupUsername}
                      onChange={(e) => handleLookupChange(e.target.value)}
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2">
                      {lookupLoading
                        ? <div className="w-4 h-4 border-2 border-blue-400/30 border-t-blue-400 rounded-full animate-spin" />
                        : <Search size={14} style={{ color: 'var(--text-muted)' }} />
                      }
                    </span>
                  </div>

                  {/* Error state */}
                  {lookupError && (
                    <div className="flex items-center gap-1.5 mt-2 p-2.5 rounded-xl"
                      style={{ background: 'rgba(252,129,129,0.1)', border: '1px solid rgba(252,129,129,0.2)' }}>
                      <AlertCircle size={13} color="var(--red)" />
                      <p className="text-xs" style={{ color: 'var(--red)' }}>{lookupError}</p>
                    </div>
                  )}

                  {/* Found user card */}
                  {lookupResult && !lookupError && (
                    <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
                      className="mt-2 p-3 rounded-xl flex items-center gap-3"
                      style={{ background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.16)' }}>
                      <div className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0"
                        style={{ background: 'rgba(34,197,94,0.12)', color: 'var(--accent)' }}>
                        <User size={16} />
                      </div>
                      <div>
                        <p className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                          {lookupResult.displayName}
                        </p>
                        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          @{lookupResult.username} · {lookupResult.walletAccounts.length} akun terdaftar
                        </p>
                      </div>
                      <CheckCircle2 size={18} color="var(--accent)" className="ml-auto flex-shrink-0" />
                    </motion.div>
                  )}
                </div>

                {/* Receiver account picker */}
                {lookupResult && lookupResult.walletAccounts.length > 0 && (
                  <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>
                    <ExtAccountPicker />
                  </motion.div>
                )}

                {/* Transfer preview */}
                {lookupResult && toExtAccountId && getRawAmount() > 0 && (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                    className="p-3.5 rounded-xl space-y-1.5"
                    style={{ background: 'rgba(99,179,237,0.08)', border: '1px solid rgba(99,179,237,0.2)' }}>
                    <p className="text-xs font-semibold" style={{ color: 'var(--blue)' }}>Preview Transfer</p>
                    {[
                      { label: 'Jumlah',  value: formatCurrency(getRawAmount()) },
                      { label: 'Ke',      value: `@${lookupResult.username} (${lookupResult.walletAccounts.find(a => a.id === toExtAccountId)?.name || ''})` },
                      { label: 'Dari',    value: `${wallet}${walletAccountId ? ` · ${walletAccounts.find(a => a.id === walletAccountId)?.name || ''}` : ''}` },
                    ].map((r) => (
                      <div key={r.label} className="flex justify-between text-xs">
                        <span style={{ color: 'var(--text-muted)' }}>{r.label}</span>
                        <span className="font-medium" style={{ color: 'var(--text-primary)' }}>{r.value}</span>
                      </div>
                    ))}
                  </motion.div>
                )}
              </div>
            )}

            {/* Date */}
            <div>
              <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>Tanggal</label>
              <input type="date" className="input-glass text-sm" value={date}
                onChange={(e) => setDate(e.target.value)} />
            </div>

            {/* Recurring toggle — only for income/expense, not edit mode */}
            {!isEdit && !isSplit && type !== 'transfer' && (
              <div className="rounded-2xl p-4" style={{ background: isRecurring ? 'rgba(34,197,94,0.07)' : 'var(--surface-subtle)', border: `1px solid ${isRecurring ? 'rgba(34,197,94,0.25)' : 'var(--border)'}` }}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-base">🔁</span>
                    <div>
                      <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        Jadikan Berulang
                      </p>
                      <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        Otomatis dicatat sesuai frekuensi
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsRecurring((v) => !v)}
                    className="relative w-12 h-6 rounded-full transition-all flex-shrink-0"
                    style={{ background: isRecurring ? 'var(--accent)' : 'rgba(0,0,0,0.15)' }}
                  >
                    <div className="absolute top-0.5 transition-all rounded-full w-5 h-5 bg-white shadow-sm"
                      style={{ left: isRecurring ? '26px' : '2px' }} />
                  </button>
                </div>
                {isRecurring && (
                  <div className="mt-3 grid grid-cols-3 gap-2">
                    {RECURRING_FREQS.map((f) => (
                      <button key={f.value}
                        onClick={() => setRecurringFrequency(f.value)}
                        className="py-2 rounded-xl text-xs font-semibold transition-all"
                        style={{
                          background: recurringFrequency === f.value ? 'var(--accent)' : 'var(--surface-btn-sm)',
                          color: recurringFrequency === f.value ? '#fff' : 'var(--text-muted)',
                          border: `1px solid ${recurringFrequency === f.value ? 'var(--accent)' : 'var(--border)'}`,
                        }}>
                        {f.icon} {f.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!isEdit && type !== 'transfer' && (
              <div aria-live="polite" className="text-sm">
                {duplicate ? (
                  <div className="rounded-2xl p-3 space-y-2" style={{ background: 'var(--gold-dim)', border: '1px solid var(--gold)' }}>
                    <div role="alert" style={{ color: 'var(--text-primary)' }}>
                      <strong>Transaksi mirip sudah tercatat</strong>
                      <div>{duplicate.description} · {formatCurrency(duplicate.amount)} · {duplicate.date.split('T')[0]}</div>
                      <div>Nominal, tanggal, deskripsi, dan sumber dana sama. Periksa agar tidak tercatat dua kali.</div>
                    </div>
                    <label className="flex items-center gap-3 py-2 cursor-pointer" style={{ color: 'var(--text-primary)' }}>
                      <input type="checkbox" checked={duplicateAcknowledged}
                        onChange={event => setAcknowledgedDuplicate(event.target.checked ? duplicateKey : '')} />
                      Tetap simpan sebagai transaksi baru
                    </label>
                  </div>
                ) : (transactionsLoading || transactionsError) ? (
                  <span style={{ color: 'var(--text-muted)' }}>
                    {transactionsError ? 'Pemeriksaan duplikat tidak tersedia. Periksa riwayat sebelum menyimpan.' : 'Memeriksa riwayat transaksi…'}
                  </span>
                ) : null}
              </div>
            )}

            {!isEdit && type === 'expense' && (
              <div className="rounded-2xl p-3 space-y-3" style={{ border: '1px solid var(--border)' }}>
                <label className="flex items-center gap-3 text-sm font-semibold">
                  <input type="checkbox" checked={splitEnabled} onChange={event => { setSplitEnabled(event.target.checked); if (event.target.checked) setIsRecurring(false) }} />
                  Bagi pembayaran ke beberapa kategori
                </label>
                {isSplit && (
                  <>
                    <p className="text-xs mb-0">Dibuat sebagai {splitParts.length} catatan dalam satu penyimpanan. Edit/hapus per bagian; struk hanya di bagian pertama. Tidak mendukung transaksi berulang.</p>
                    {splitParts.map((part, index) => (
                      <div key={index} className="space-y-2">
                        <label className="block text-xs">Kategori bagian {index + 1}
                          <select className="input-glass mt-1" value={part.categoryId} onChange={event => setSplitParts(parts => parts.map((value, i) => i === index ? { ...value, categoryId: event.target.value } : value))}>
                            <option value="">Pilih kategori</option>
                            {categories.filter(cat => cat.type === 'expense').map(cat => <option key={cat.id} value={cat.id}>{cat.name}</option>)}
                          </select>
                        </label>
                        <label className="block text-xs">Nominal bagian {index + 1} (Rp)
                          <input type="number" min="1" step="1" className="input-glass mt-1" value={part.amount} onChange={event => setSplitParts(parts => parts.map((value, i) => i === index ? { ...value, amount: event.target.value } : value))} />
                        </label>
                        {splitParts.length > 2 && <button type="button" className="text-xs py-2" onClick={() => setSplitParts(parts => parts.filter((_, i) => i !== index))}>Hapus bagian {index + 1}</button>}
                      </div>
                    ))}
                    {splitParts.length < 10 && <button type="button" className="btn-ghost w-full" onClick={() => setSplitParts(parts => [...parts, { categoryId: '', amount: '' }])}>Tambah bagian</button>}
                    <div role="status" className="text-sm">Total bagian: {formatCurrency(splitTotal)} / {formatCurrency(getRawAmount())}</div>
                  </>
                )}
              </div>
            )}
            {isEdit && transaction?.splitGroupId && <p className="text-xs">Bagian {transaction.splitIndex}/{transaction.splitCount} dari pembayaran split. Perubahan hanya berlaku pada bagian ini.</p>}

            {/* Save button */}
            <button
              onClick={handleSave}
              disabled={saving || uploadingAttachment}
              className="w-full py-4 flex items-center justify-center gap-2 rounded-2xl font-semibold text-base transition-all active:scale-[0.98]"
              style={{
                background: saving || uploadingAttachment
                  ? 'rgba(34,197,94,0.55)'
                  : type === 'expense'
                    ? 'linear-gradient(135deg, #ef4444, #dc2626)'
                    : type === 'income'
                      ? 'linear-gradient(135deg, #22c55e, #16a34a)'
                      : 'linear-gradient(135deg, #3b82f6, #2563eb)',
                color: '#fff',
                border: 'none',
                boxShadow: saving || uploadingAttachment ? 'none' : '0 4px 16px rgba(0,0,0,0.18)',
                opacity: saving || uploadingAttachment ? 0.7 : 1,
                cursor: saving || uploadingAttachment ? 'not-allowed' : 'pointer',
                fontFamily: 'var(--font-space)',
              }}>
              {saving || uploadingAttachment
                ? <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin"/>
                : <span className="tracking-wide">
                    {type === 'transfer' && transferMode === 'external'
                      ? `💸 Kirim${lookupResult ? ` ke @${lookupResult.username}` : ''}`
                      : isEdit ? '✓ Simpan Perubahan' : '+ Tambah Transaksi'
                    }
                  </span>
              }
            </button>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  )
}
