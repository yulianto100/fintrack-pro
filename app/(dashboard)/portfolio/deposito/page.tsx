'use client'

import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useSearchParams } from 'next/navigation'
import { motion, AnimatePresence } from 'framer-motion'
import { useApiList } from '@/hooks/useApiData'
import { formatCurrency, formatDate, formatNumber, enrichDeposit, capitalizeFirst } from '@/lib/utils'
import type { Deposit, DepositWithCountdown, WalletType } from '@/types'
import { Plus, Trash2, Bell, Clock, CheckCircle, X, Sparkles, Pencil, AlertCircle, Wallet, CheckCircle2 } from 'lucide-react'
import { useBalanceVisibility } from '@/hooks/useBalanceVisibility'
import { BankLogo } from '@/components/shared/BankLogo'
import toast from 'react-hot-toast'
import { toastConfirm } from '@/lib/toast-undo'
import { EmptyHint } from '@/components/shared/EmptyHint'
import { SkeletonCard } from '@/components/shared/Skeleton'
import { todayDateKey } from '@/lib/date-key'

// Common bank names for quick-select autocomplete
const BANK_SUGGESTIONS = ['BCA', 'Mandiri', 'BRI', 'BNI', 'CIMB Niaga', 'Jago', 'Sinarmas', 'Danamon', 'Permata', 'BTN']

interface WalletAccount { id: string; name: string; type: 'bank' | 'ewallet'; balance: number }

const WALLET_OPTS: { value: WalletType; icon: string; label: string }[] = [
  { value: 'cash',    icon: '💵', label: 'Tunai'    },
  { value: 'bank',    icon: '🏦', label: 'Bank'     },
  { value: 'ewallet', icon: '📱', label: 'E-Wallet' },
]

/** Find or create Investasi income category */
async function getOrCreateInvestasiCategory(): Promise<{ id: string; name: string; icon: string }> {
  try {
    const res  = await fetch('/api/categories?type=income')
    const json = await res.json()
    if (json.success && Array.isArray(json.data)) {
      const found = json.data.find((c: { name: string }) => c.name.toLowerCase() === 'investasi')
      if (found) return { id: found.id, name: found.name, icon: found.icon }
    }
    const cr = await fetch('/api/categories', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Investasi', type: 'income', icon: '📈', color: '#22C55E' }),
    })
    const cj = await cr.json()
    if (cj.success) return { id: cj.data.id, name: 'Investasi', icon: '📈' }
  } catch { /* fall through */ }
  return { id: '', name: 'Investasi', icon: '📈' }
}

export default function DepositoPage() {
  const searchParams = useSearchParams()
  const { data: deposits, loading, refetch } = useApiList<Deposit>('/api/portfolio/deposits?status=all', { refreshMs: 30000 })
  const { hidden } = useBalanceVisibility()
  const MASKED = '••••••'
  const [showAdd,     setShowAdd    ] = useState(false)
  // Intent-scoped idempotency key — retry of the same save replays it;
  // regenerated after every success so a new intent gets a fresh id.
  const addRequestIdRef = useRef(crypto.randomUUID())
  const [showHistory, setShowHistory] = useState(false)
  const [saving,      setSaving     ] = useState(false)
  const [form, setForm] = useState({
    bankName: '', nominal: '', interestRate: '', tenorMonths: '',
    startDate: todayDateKey(), notes: '',
  })

  // ── Wallet state for add form ──
  const [walletAccounts,        setWalletAccounts       ] = useState<WalletAccount[]>([])
  const [targetWallet,          setTargetWallet         ] = useState<WalletType>('bank')
  const [targetWalletAccountId, setTargetWalletAccountId] = useState('')

  useEffect(() => {
    fetch('/api/wallet-accounts').then(r => r.json())
      .then(j => { if (j.success) setWalletAccounts(j.data || []) }).catch(() => {})
  }, [])

  const prefillNominal = searchParams.get('prefillNominal')
  useEffect(() => {
    if (!prefillNominal) return
    const amount = Number(prefillNominal)
    if (!Number.isFinite(amount) || amount <= 0) return
    setForm((prev) => ({ ...prev, nominal: String(Math.round(amount)) }))
    setShowAdd(true)
  }, [prefillNominal])

  // ── Edit modal state ──
  const [editTarget, setEditTarget] = useState<Deposit | null>(null)
  const [editForm,   setEditForm  ] = useState({ bankName: '', nominal: '', interestRate: '', tenorMonths: '', startDate: '', notes: '' })
  const [editSaving, setEditSaving] = useState(false)
  const [editErrors, setEditErrors] = useState<Record<string, string>>({})

  const enriched = useMemo(() => (deposits || []).map(enrichDeposit), [deposits])
  const active   = useMemo(() => enriched.filter((d) => d.status === 'active').sort((a, b) => a.daysRemaining - b.daysRemaining), [enriched])
  const history  = useMemo(() => enriched.filter((d) => d.status !== 'active'), [enriched])

  const totals = useMemo(() => ({
    nominal:    active.reduce((s, d) => s + d.nominal, 0),
    finalValue: active.reduce((s, d) => s + d.finalValue, 0),
    interest:   active.reduce((s, d) => s + d.totalInterest, 0),
  }), [active])

  // ── Auto-complete deposits when progress >= 100% + auto-transaction ──
  const autoCompleteMatured = useCallback(async (list: DepositWithCountdown[]) => {
    const matured = list.filter((d) => d.percentComplete >= 100 && d.status === 'active')
    if (matured.length === 0) return

    for (const d of matured) {
      try {
        const response = await fetch('/api/portfolio/deposits', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: d.id, status: 'matured', updatedAt: new Date().toISOString() }),
        })
        const result = await response.json()
        if (!response.ok || !result.success) {
          toast.error(result.error || 'Pencairan belum terkonfirmasi', { id: `deposit-payout-${d.id}` })
          continue
        }
        // Payout income transaction + wallet credit are created server-side by
        // the PATCH handler (idempotent, keyed `deposit_payout_<id>`) — the
        // browser must NOT create its own income row or the payout can double.
        const finalAmount  = d.netFinalValue ?? d.finalValue
        const wallet       = (d.targetWallet as WalletType) || 'bank'
        const walletLabel  = WALLET_OPTS.find(w => w.value === wallet)?.label ?? wallet
        const accountName  = d.targetWalletAccountName || walletLabel

        toast.success(`🏦 Deposito ${d.bankName} cair — ${formatCurrency(finalAmount)} masuk ke ${accountName}`, { duration: 5000 })
      } catch { /* silent fail */ }
    }
    if (matured.length > 0) {
      // Sync wallet account balances so stored balance reflects the proceeds immediately
      try { await fetch('/api/wallet-accounts/sync', { method: 'POST' }) } catch { /* silent */ }
      window.dispatchEvent(new CustomEvent('fintrack:wallet-updated'))
      refetch()
    }
  }, [refetch])

  // Run auto-complete check whenever deposits are refreshed
  useEffect(() => {
    if (active.length > 0) {
      autoCompleteMatured(active)
    }
  }, [active, autoCompleteMatured])

  const handleAdd = async () => {
    if (!form.bankName || !form.nominal || !form.interestRate || !form.tenorMonths || !form.startDate) {
      toast.error('Isi semua field'); return
    }
    setSaving(true)
    try {
      const payload: Record<string, unknown> = { ...form, requestId: addRequestIdRef.current }
      if (targetWallet)           payload.targetWallet            = targetWallet
      if (targetWalletAccountId)  payload.targetWalletAccountId  = targetWalletAccountId
      const accountName = walletAccounts.find(a => a.id === targetWalletAccountId)?.name
      if (accountName)            payload.targetWalletAccountName = accountName

      const res  = await fetch('/api/portfolio/deposits', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error)
      toast.success('Deposito berhasil ditambahkan! ✓')
      addRequestIdRef.current = crypto.randomUUID()
      setShowAdd(false)
      refetch()
      setForm({ bankName: '', nominal: '', interestRate: '', tenorMonths: '', startDate: todayDateKey(), notes: '' })
      setTargetWallet('bank')
      setTargetWalletAccountId('')
    } catch (err) { toast.error(err instanceof Error && err.message ? err.message : 'Gagal menambahkan deposito') }
    finally { setSaving(false) }
  }

  const doDelete = async (id: string) => {
    await fetch(`/api/portfolio/deposits?id=${id}`, { method: 'DELETE' })
    toast.success('Deposito dihapus')
    refetch()
  }

  const handleDelete = (id: string) => {
    const deposit = deposits.find((d) => d.id === id)
    toastConfirm(`Hapus deposito ${deposit?.bankName || 'ini'}?`, () => doDelete(id))
  }

  // ── Feature #7: Auto-capitalization — capitalize first letter as user types ──
  const handleBankNameChange = (value: string) => {
    const capitalized = capitalizeFirst(value)
    setForm((prev) => ({ ...prev, bankName: capitalized }))
  }

  // ── Edit handlers ──
  const openEdit = (d: Deposit) => {
    setEditTarget(d)
    setEditForm({
      bankName:     d.bankName,
      nominal:      String(d.nominal),
      interestRate: String(d.interestRate),
      tenorMonths:  String(d.tenorMonths),
      startDate:    d.startDate,
      notes:        d.notes || '',
    })
    setEditErrors({})
  }

  const handleEdit = async () => {
    if (!editTarget) return
    const e: Record<string, string> = {}
    if (!editForm.bankName)     e.bankName     = 'Nama bank wajib diisi'
    if (!editForm.nominal)      e.nominal      = 'Nominal wajib diisi'
    if (!editForm.interestRate) e.interestRate = 'Bunga wajib diisi'
    if (!editForm.tenorMonths)  e.tenorMonths  = 'Tenor wajib diisi'
    if (Object.keys(e).length) { setEditErrors(e); return }
    setEditErrors({})
    setEditSaving(true)
    try {
      const res = await fetch('/api/portfolio/deposits', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: editTarget.id, ...editForm }),
      })
      const json = await res.json()
      if (!json.success) throw new Error(json.error)
      toast.success('Deposito berhasil diupdate! ✓')
      setEditTarget(null); refetch()
    } catch (err) { toast.error(err instanceof Error && err.message ? err.message : 'Gagal mengupdate deposito') }
    finally { setEditSaving(false) }
  }

  const getDaysColor = (days: number) => {
    if (days <= 1) return 'var(--red)'
    if (days <= 7) return '#f97316'
    if (days <= 30) return '#f59e0b'
    return 'var(--accent)'
  }

  const TAX_RATE = 20 // PPh final deposito Indonesia

  const preview = useMemo(() => {
    if (!form.nominal || !form.interestRate || !form.tenorMonths) return null
    const nom         = parseFloat(form.nominal)
    const rate        = parseFloat(form.interestRate)
    const tenor       = parseInt(form.tenorMonths)
    const grossInt    = nom * (rate / 100 / 12) * tenor
    const tax         = grossInt * (TAX_RATE / 100)
    const netInt      = grossInt - tax
    const netFinal    = nom + netInt
    return { interest: grossInt, tax, netInterest: netInt, finalValue: nom + grossInt, netFinalValue: netFinal }
  }, [form.nominal, form.interestRate, form.tenorMonths])

  return (
    <div className="px-4 py-6 max-w-2xl mx-auto">
      <div className="flex items-center justify-between mb-5">
        <div>
          <h1 className="text-xl font-display font-bold" style={{ color: 'var(--text-primary)' }}>🏦 Deposito</h1>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Notifikasi otomatis jatuh tempo</p>
        </div>
        <button onClick={() => setShowAdd(true)} className="btn-primary px-4 py-2 flex items-center gap-1.5 text-sm">
          <Plus size={16} /> Tambah
        </button>
      </div>

      {/* Summary */}
      <div className="glass-card p-5 mb-5" style={{ borderColor: 'rgba(168,85,247,0.2)' }}>
        <div className="flex flex-col gap-0 rounded-xl overflow-hidden" style={{ background: 'var(--surface-close)' }}>
          {[
            { label: 'Total Modal',  val: totals.nominal,    color: '#d6aaff' },
            { label: 'Total Bunga',  val: totals.interest,   color: 'var(--accent)' },
            { label: 'Nilai Akhir',  val: totals.finalValue, color: 'var(--text-primary)' },
          ].map((row, i) => (
            <div key={row.label}
              className="flex items-center justify-between px-4 py-3"
              style={{ borderBottom: i < 2 ? '1px solid var(--border)' : 'none' }}>
              <p className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>{row.label}</p>
              <p className="text-sm font-bold font-mono" style={{ color: row.color, letterSpacing: hidden ? 1 : 'normal' }}>{hidden ? MASKED : formatCurrency(row.val)}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Active deposits */}
      {loading ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <SkeletonCard key={i} style={{ height: 128 }} />)}</div>
      ) : !active.length ? (
        <div className="glass-card">
          <EmptyHint
            icon={<BankLogo provider="bca" size={38} rounded={12} />}
            title="Belum ada deposito aktif"
            description="Tambahkan deposito untuk memantau jatuh tempo dan estimasi bunga"
            primaryCta={{ label: 'Tambah Deposito', onClick: () => setShowAdd(true) }}
          />
        </div>
      ) : (
        <div className="space-y-3">
          {active.map((d) => {
            const dayColor = getDaysColor(d.daysRemaining)
            const isUrgent = d.daysRemaining <= 3
            // Show auto-complete badge if nearly done
            const isNearlyDone = d.percentComplete >= 95

            return (
              <motion.div key={d.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                className="glass-card p-4 relative overflow-hidden"
                style={{ borderColor: isUrgent ? 'rgba(239,68,68,0.3)' : 'var(--border)' }}>
                {isUrgent && (
                  <div className="absolute top-0 right-0 left-0 h-0.5"
                    style={{ background: 'linear-gradient(90deg, transparent, var(--red), transparent)' }} />
                )}
                <div className="flex items-start justify-between mb-3">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <p className="font-bold" style={{ color: 'var(--text-primary)' }}>{d.bankName}</p>
                      {isUrgent && <Bell size={14} color="var(--red)" className="animate-pulse" />}
                      {isNearlyDone && !isUrgent && (
                        <span className="flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full"
                          style={{ background: 'rgba(34,197,94,0.10)', color: 'var(--accent)' }}>
                          <Sparkles size={9}/> Auto-selesai
                        </span>
                      )}
                    </div>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      {d.interestRate}% / thn · {d.tenorMonths} bulan
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => openEdit(d)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center"
                      style={{ background: 'rgba(168,85,247,0.10)', color: '#c084fc', border: '1px solid rgba(168,85,247,0.18)' }}>
                      <Pencil size={12} />
                    </button>
                    <button onClick={() => handleDelete(d.id)} className="w-7 h-7 rounded-lg flex items-center justify-center"
                      style={{ background: 'var(--red-dim)', color: 'var(--red)' }}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-0 mb-3 rounded-xl overflow-hidden" style={{ background: 'var(--surface-close)' }}>
                  {[
                    { label: 'Modal',       value: hidden ? MASKED : formatCurrency(d.nominal),       color: '#d6aaff' },
                    { label: 'Bunga',       value: hidden ? MASKED : formatCurrency(d.totalInterest), color: 'var(--accent)' },
                    { label: 'Nilai Akhir', value: hidden ? MASKED : formatCurrency(d.finalValue),    color: 'var(--text-primary)' },
                  ].map((row, ri) => (
                    <div key={row.label}
                      className="flex items-center justify-between px-3 py-2"
                      style={{ borderBottom: ri < 2 ? '1px solid var(--border)' : 'none' }}>
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{row.label}</p>
                      <p className="text-xs font-bold font-mono" style={{ color: row.color }}>{row.value}</p>
                    </div>
                  ))}
                  <div className="flex items-center justify-between px-3 pb-2 pt-2">
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Sisa Hari</p>
                    <p className="text-xs font-bold" style={{ color: dayColor }}>
                      {d.daysRemaining <= 0 ? '🔔 HARI INI!' : `${d.daysRemaining} hari`}
                    </p>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="progress-bar mb-2">
                  <div className="progress-bar-fill" style={{ width: `${d.percentComplete}%`, background: dayColor }} />
                </div>
                <div className="flex items-center justify-between text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  <span>{formatDate(d.startDate, 'dd MMM yy')}</span>
                  <div className="flex items-center gap-1">
                    <Clock size={10} />
                    <span>{d.percentComplete.toFixed(0)}%</span>
                  </div>
                  <span>{formatDate(d.maturityDate, 'dd MMM yy')}</span>
                </div>
              </motion.div>
            )
          })}
        </div>
      )}

      {/* History toggle */}
      {history.length > 0 && (
        <div className="mt-6">
          <button onClick={() => setShowHistory(!showHistory)}
            className="w-full flex items-center justify-between py-3 px-4 rounded-xl mb-3"
            style={{ background: 'var(--surface-btn-sm)', color: 'var(--text-secondary)' }}>
            <span className="text-sm font-medium">Riwayat Deposito ({history.length})</span>
            <CheckCircle size={16} color="var(--text-muted)" />
          </button>
          <AnimatePresence>
            {showHistory && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }} className="overflow-hidden space-y-2">
                {history.map((d) => (
                  <div key={d.id} className="glass-card p-3 flex items-center justify-between opacity-60">
                    <div>
                      <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{d.bankName}</p>
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        {formatCurrency(d.nominal)} · Cair {formatDate(d.maturityDate)}
                      </p>
                    </div>
                    <p className="text-sm font-bold" style={{ color: 'var(--accent)' }}>+{formatCurrency(d.totalInterest)}</p>
                  </div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Add modal */}
      <AnimatePresence>
        {showAdd && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="absolute inset-0" style={{ background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)' }}
              onClick={() => setShowAdd(false)} />
            <motion.div initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 30, stiffness: 350 }}
              className="relative w-full max-w-md mx-auto rounded-t-3xl sm:rounded-3xl p-6"
              style={{ background: 'var(--surface-modal)', border: '1px solid var(--border)', maxHeight: '90dvh', overflowY: 'auto' }}
              onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-5">
                <h2 className="font-display font-bold text-lg" style={{ color: 'var(--text-primary)' }}>Tambah Deposito</h2>
                <button onClick={() => setShowAdd(false)} className="w-8 h-8 rounded-full flex items-center justify-center"
                  style={{ background: 'var(--surface-close)', color: 'var(--text-secondary)' }}>
                  <X size={16} />
                </button>
              </div>
              <div className="space-y-4">

                {/* Bank Name with auto-cap + quick suggestions */}
                <div>
                  <label className="text-xs mb-1.5 block" style={{ color: 'var(--text-muted)' }}>Nama Bank</label>
                  <input
                    type="text"
                    className="input-glass"
                    placeholder="contoh: BCA, Mandiri, BRI"
                    value={form.bankName}
                    onChange={(e) => handleBankNameChange(e.target.value)}
                  />
                  {/* Quick suggestions */}
                  {!form.bankName && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {BANK_SUGGESTIONS.map((b) => (
                        <button key={b}
                          onClick={() => setForm((p) => ({ ...p, bankName: b }))}
                          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs"
                          style={{ background: 'var(--surface-close)', color: 'var(--text-secondary)', border: '1px solid var(--border)' }}>
                          <BankLogo provider={b} size={16} rounded={5} />
                          <span>{b}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs mb-1.5 block" style={{ color: 'var(--text-muted)' }}>Nominal (Rp)</label>
                  <input type="number" className="input-glass" placeholder="contoh: 10000000"
                    value={form.nominal} onChange={(e) => setForm({ ...form, nominal: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs mb-1.5 block" style={{ color: 'var(--text-muted)' }}>Bunga (%/thn)</label>
                    <input type="number" step="0.01" className="input-glass" placeholder="contoh: 4.5"
                      value={form.interestRate} onChange={(e) => setForm({ ...form, interestRate: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs mb-1.5 block" style={{ color: 'var(--text-muted)' }}>Tenor (bulan)</label>
                    <input type="number" className="input-glass" placeholder="contoh: 12"
                      value={form.tenorMonths} onChange={(e) => setForm({ ...form, tenorMonths: e.target.value })} />
                  </div>
                </div>
                <div>
                  <label className="text-xs mb-1.5 block" style={{ color: 'var(--text-muted)' }}>Tanggal Mulai</label>
                  <input type="date" className="input-glass"
                    value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} />
                </div>

                {preview && (
                  <div className="p-3 rounded-xl space-y-1.5" style={{ background: 'rgba(168,85,247,0.1)', border: '1px solid rgba(168,85,247,0.2)' }}>
                    <p className="text-xs font-semibold mb-2" style={{ color: '#a855f7' }}>Preview Perhitungan (Pajak {TAX_RATE}%)</p>
                    <div className="flex justify-between text-xs">
                      <span style={{ color: 'var(--text-muted)' }}>Bunga Kotor</span>
                      <span style={{ color: 'var(--text-secondary)' }}>{formatCurrency(preview.interest)}</span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span style={{ color: 'var(--text-muted)' }}>Pajak Deposito (PPh {TAX_RATE}%)</span>
                      <span style={{ color: 'var(--red)' }}>-{formatCurrency(preview.tax)}</span>
                    </div>
                    <div className="h-px" style={{ background: 'rgba(168,85,247,0.25)' }} />
                    <div className="flex justify-between text-xs">
                      <span className="font-bold" style={{ color: 'var(--text-muted)' }}>Bunga Bersih</span>
                      <span className="font-bold" style={{ color: 'var(--accent)' }}>+{formatCurrency(preview.netInterest)}</span>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span className="font-bold" style={{ color: 'var(--text-muted)' }}>Total Akhir (Bersih)</span>
                      <span className="font-bold" style={{ color: '#a855f7' }}>{formatCurrency(preview.netFinalValue)}</span>
                    </div>
                  </div>
                )}

                <div>
                  <label className="text-xs mb-1.5 block" style={{ color: 'var(--text-muted)' }}>Catatan (opsional)</label>
                  <input type="text" className="input-glass" placeholder="Misal: Untuk dana darurat"
                    value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
                </div>

                {/* Wallet target for maturity payout */}
                <div className="p-3.5 rounded-xl space-y-3" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)' }}>
                  <p className="text-xs font-semibold uppercase tracking-wide flex items-center gap-1.5"
                    style={{ color: 'var(--text-muted)' }}>
                    <Wallet size={11} />Dana cair masuk ke
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {WALLET_OPTS.map((w) => {
                      const active = targetWallet === w.value
                      return (
                        <motion.button key={w.value} whileTap={{ scale: 0.95 }}
                          onClick={() => { setTargetWallet(w.value); setTargetWalletAccountId('') }}
                          className="flex flex-col items-center gap-1.5 py-2.5 px-2 rounded-xl transition-all"
                          style={{
                            background: active ? 'rgba(168,85,247,0.14)' : 'rgba(255,255,255,0.04)',
                            border: active ? '1.5px solid rgba(168,85,247,0.45)' : '1.5px solid rgba(255,255,255,0.08)',
                          }}>
                          <span className="text-base">{w.icon}</span>
                          <p className="text-[10px] font-semibold"
                            style={{ color: active ? '#a855f7' : 'var(--text-secondary)' }}>
                            {w.label}
                          </p>
                        </motion.button>
                      )
                    })}
                  </div>
                  {(targetWallet === 'bank' || targetWallet === 'ewallet') && (
                    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
                      {walletAccounts.filter(a => a.type === targetWallet).length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {walletAccounts.filter(a => a.type === targetWallet).map(acc => {
                            const isActive = targetWalletAccountId === acc.id
                            return (
                              <motion.button key={acc.id} whileTap={{ scale: 0.93 }}
                                onClick={() => setTargetWalletAccountId(isActive ? '' : acc.id)}
                                className="flex items-center gap-2 px-3 py-2 rounded-xl transition-all"
                                style={{
                                  background: isActive ? 'rgba(168,85,247,0.15)' : 'rgba(255,255,255,0.05)',
                                  border: isActive ? '1px solid rgba(168,85,247,0.50)' : '1px solid rgba(255,255,255,0.10)',
                                }}>
                                {isActive && <CheckCircle2 size={12} color="#a855f7" />}
                                <p className="text-xs font-semibold"
                                  style={{ color: isActive ? '#a855f7' : 'var(--text-primary)' }}>
                                  {acc.name}
                                </p>
                              </motion.button>
                            )
                          })}
                        </div>
                      ) : (
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          Belum ada rekening {targetWallet} — dana akan masuk ke saldo {targetWallet} umum.
                        </p>
                      )}
                    </motion.div>
                  )}
                </div>

                <div className="flex items-start gap-2 p-3 rounded-xl" style={{ background: 'rgba(59,130,246,0.08)' }}>
                  <Bell size={14} color="#3b82f6" style={{ marginTop: 1, flexShrink: 0 }} />
                  <p className="text-xs" style={{ color: '#3b82f6' }}>
                    Notifikasi H-3, H-2, H-1 dan hari jatuh tempo. Otomatis selesai saat progress 100%.
                  </p>
                </div>

                <button onClick={handleAdd} disabled={saving}
                  className="w-full py-3.5 rounded-2xl font-semibold text-white transition-all active:scale-[0.98]"
                  style={{
                    background: saving ? 'rgba(168,85,247,0.4)' : 'linear-gradient(135deg, #a855f7, #7c3aed)',
                    boxShadow: saving ? 'none' : '0 4px 16px rgba(168,85,247,0.28)',
                    cursor: saving ? 'not-allowed' : 'pointer',
                    fontFamily: 'var(--font-space)',
                  }}>
                  {saving ? <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin mx-auto" /> : 'Simpan Deposito'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── Edit Modal ───────────────────────────────────────────────────── */}
      <AnimatePresence>
        {editTarget && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="absolute inset-0"
              style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)' }}
              onClick={() => setEditTarget(null)} />
            <motion.div initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
              transition={{ type: 'spring', damping: 30, stiffness: 350 }}
              className="relative w-full max-w-md mx-auto rounded-t-3xl sm:rounded-3xl"
              style={{ background: 'var(--surface-sheet)', border: '1px solid var(--border)', maxHeight: '92dvh', overflowY: 'auto' }}
              onClick={(e) => e.stopPropagation()}>
              <div className="drag-indicator mt-3 sm:hidden" />
              <div className="flex items-center justify-between px-5 py-4">
                <h2 className="font-display font-bold text-lg" style={{ color: 'var(--text-primary)' }}>Edit Deposito</h2>
                <button onClick={() => setEditTarget(null)}
                  className="w-9 h-9 rounded-full flex items-center justify-center"
                  style={{ background: 'rgba(0,0,0,0.06)', color: 'var(--text-secondary)' }}>
                  <X size={18} />
                </button>
              </div>
              <div className="px-5 pb-7 space-y-4">
                <div className="p-3 rounded-xl" style={{ background: 'rgba(168,85,247,0.07)', border: '1px solid rgba(168,85,247,0.14)' }}>
                  <p className="text-xs font-bold" style={{ color: '#c084fc' }}>{editTarget.bankName}</p>
                </div>

                {/* Bank name */}
                <div>
                  <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Nama Bank <span style={{ color: 'var(--accent)' }}>*</span>
                  </label>
                  <input type="text" className="input-glass" placeholder="Contoh: BCA"
                    value={editForm.bankName}
                    onChange={(e) => setEditForm({ ...editForm, bankName: capitalizeFirst(e.target.value) })} />
                  {editErrors.bankName && (
                    <div className="flex items-center gap-1 mt-1">
                      <AlertCircle size={11} color="var(--red)" />
                      <p className="text-[11px]" style={{ color: 'var(--red)' }}>{editErrors.bankName}</p>
                    </div>
                  )}
                </div>

                <div>
                  <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Nominal (Rp) <span style={{ color: 'var(--accent)' }}>*</span>
                  </label>
                  <input type="number" className="input-glass" placeholder="Contoh: 10000000"
                    value={editForm.nominal} onChange={(e) => setEditForm({ ...editForm, nominal: e.target.value })} />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                      Bunga (%/thn) <span style={{ color: 'var(--accent)' }}>*</span>
                    </label>
                    <input type="number" step="0.01" className="input-glass" placeholder="Contoh: 4.5"
                      value={editForm.interestRate} onChange={(e) => setEditForm({ ...editForm, interestRate: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
                      Tenor (bulan) <span style={{ color: 'var(--accent)' }}>*</span>
                    </label>
                    <input type="number" className="input-glass" placeholder="Contoh: 12"
                      value={editForm.tenorMonths} onChange={(e) => setEditForm({ ...editForm, tenorMonths: e.target.value })} />
                  </div>
                </div>

                <div>
                  <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>Tanggal Mulai</label>
                  <input type="date" className="input-glass"
                    value={editForm.startDate} onChange={(e) => setEditForm({ ...editForm, startDate: e.target.value })} />
                </div>

                <div>
                  <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>Catatan (opsional)</label>
                  <input type="text" className="input-glass" placeholder="Catatan"
                    value={editForm.notes} onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} />
                </div>

                <button onClick={handleEdit} disabled={editSaving}
                  className="w-full py-3.5 rounded-2xl font-semibold text-white transition-all active:scale-[0.98]"
                  style={{
                    background: editSaving ? 'rgba(168,85,247,0.4)' : 'linear-gradient(135deg, #a855f7, #7c3aed)',
                    boxShadow: editSaving ? 'none' : '0 4px 16px rgba(168,85,247,0.28)',
                    cursor: editSaving ? 'not-allowed' : 'pointer',
                    fontFamily: 'var(--font-space)',
                  }}>
                  {editSaving ? <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin mx-auto" /> : '✓ Simpan Perubahan'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
