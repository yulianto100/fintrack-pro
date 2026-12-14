'use client'

import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { motion, AnimatePresence } from 'framer-motion'
import {
  AlertCircle, ArrowLeft, Info, Pencil, Plus, RefreshCw, Trash2,
  TrendingDown, TrendingUp, X,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { useApiData, useApiList } from '@/hooks/useApiData'
import { useBalanceVisibility } from '@/hooks/useBalanceVisibility'
import { EmptyHint } from '@/components/shared/EmptyHint'
import { SkeletonCard } from '@/components/shared/Skeleton'
import { toastConfirm } from '@/lib/toast-undo'
import { formatCurrency, formatDate, formatNumber } from '@/lib/utils'
import { todayDateKey } from '@/lib/date-key'
import {
  FX_CURRENCIES,
  computeCurrencyMetrics,
  fxCurrencyMeta,
  validateCurrencyHoldingInput,
} from '@/lib/fx'
import type { CurrencyCode, CurrencyHolding, FxRateMap } from '@/types'

const MASKED = '••••••'
const ACCENT = '#f59e0b'

interface FormState {
  currency: CurrencyCode
  amount: string
  avgRate: string
  buyDate: string
  notes: string
}

function emptyForm(): FormState {
  return {
    currency: 'USD',
    amount: '',
    avgRate: '',
    buyDate: todayDateKey(),
    notes: '',
  }
}

// ─── Small shared UI ────────────────────────────────────────────────────────

function Field({ label, required, error, children }: {
  label: string; required?: boolean; error?: string; children: React.ReactNode
}) {
  return (
    <div>
      <label className="text-xs mb-1.5 block font-semibold" style={{ color: 'var(--text-muted)' }}>
        {label} {required && <span style={{ color: ACCENT }}>*</span>}
      </label>
      {children}
      {error && (
        <div className="flex items-center gap-1 mt-1">
          <AlertCircle size={11} color="var(--red)" />
          <p className="text-[11px]" style={{ color: 'var(--red)' }}>{error}</p>
        </div>
      )}
    </div>
  )
}

function ModalShell({ title, onClose, children }: {
  title: string; onClose: () => void; children: React.ReactNode
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        className="absolute inset-0"
        style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)' }}
        onClick={onClose} />
      <motion.div initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }}
        transition={{ type: 'spring', damping: 30, stiffness: 350 }}
        className="relative w-full max-w-md mx-auto rounded-t-3xl sm:rounded-3xl"
        style={{ background: 'var(--surface-sheet)', border: '1px solid var(--border)', maxHeight: '92dvh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}>
        <div className="drag-indicator mt-3 sm:hidden" />
        <div className="flex items-center justify-between px-5 py-4">
          <h2 className="font-display font-bold text-lg" style={{ color: 'var(--text-primary)' }}>{title}</h2>
          <button onClick={onClose}
            className="w-9 h-9 rounded-full flex items-center justify-center"
            style={{ background: 'rgba(0,0,0,0.06)', color: 'var(--text-secondary)' }}>
            <X size={18} />
          </button>
        </div>
        {children}
      </motion.div>
    </div>
  )
}

function CurrencyFormBody({
  form, setForm, errors, rates, rateLoading,
}: {
  form: FormState
  setForm: React.Dispatch<React.SetStateAction<FormState>>
  errors: Record<string, string>
  rates: FxRateMap | null
  rateLoading: boolean
}) {
  const meta = fxCurrencyMeta(form.currency)
  const currentRate = rates?.[form.currency]?.rate
  const preview = computeCurrencyMetrics(
    form.amount,
    form.avgRate,
    currentRate,
  )

  return (
    <div className="px-5 pb-5 space-y-4">
      <Field label="Mata uang" required error={errors.currency}>
        <div className="grid grid-cols-3 gap-2">
          {FX_CURRENCIES.map((currency) => {
            const selected = form.currency === currency.code
            return (
              <button key={currency.code} type="button"
                onClick={() => setForm((prev) => ({ ...prev, currency: currency.code }))}
                className="rounded-xl px-2 py-2.5 text-left transition-all active:scale-[0.97]"
                style={{
                  background: selected ? 'rgba(245,158,11,0.14)' : 'var(--surface-2)',
                  border: `1px solid ${selected ? 'rgba(245,158,11,0.45)' : 'var(--border)'}`,
                }}>
                <span className="block text-base leading-none">{currency.flag}</span>
                <span className="block mt-1 text-[11px] font-bold" style={{ color: selected ? ACCENT : 'var(--text-primary)' }}>
                  {currency.code}
                </span>
              </button>
            )
          })}
        </div>
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label={`Jumlah ${form.currency}`} required error={errors.amount}>
          <input
            type="number" min="0" step="any" inputMode="decimal"
            value={form.amount}
            onChange={(e) => setForm((prev) => ({ ...prev, amount: e.target.value }))}
            placeholder="0"
            className="w-full rounded-xl px-3 py-2.5 text-sm outline-none"
            style={{ background: 'var(--surface-2)', border: `1px solid ${errors.amount ? 'var(--red)' : 'var(--border)'}`, color: 'var(--text-primary)' }}
          />
        </Field>
        <Field label="Kurs beli (Rp / unit)" required error={errors.avgRate}>
          <input
            type="number" min="0" step="any" inputMode="decimal"
            value={form.avgRate}
            onChange={(e) => setForm((prev) => ({ ...prev, avgRate: e.target.value }))}
            placeholder="0"
            className="w-full rounded-xl px-3 py-2.5 text-sm outline-none"
            style={{ background: 'var(--surface-2)', border: `1px solid ${errors.avgRate ? 'var(--red)' : 'var(--border)'}`, color: 'var(--text-primary)' }}
          />
        </Field>
      </div>

      <button type="button"
        disabled={!currentRate || rateLoading}
        onClick={() => { if (currentRate) setForm((prev) => ({ ...prev, avgRate: String(currentRate) })) }}
        className="w-full rounded-xl px-3 py-2 text-xs font-semibold transition-all active:scale-[0.98] disabled:opacity-40"
        style={{ background: 'rgba(245,158,11,0.10)', border: '1px solid rgba(245,158,11,0.25)', color: ACCENT }}>
        {rateLoading
          ? 'Memuat kurs…'
          : currentRate
            ? `Pakai kurs sekarang: ${formatCurrency(currentRate)} / ${form.currency}`
            : 'Kurs sekarang belum tersedia'}
      </button>

      <Field label="Tanggal beli" error={errors.buyDate}>
        <input
          type="date"
          value={form.buyDate}
          onChange={(e) => setForm((prev) => ({ ...prev, buyDate: e.target.value }))}
          className="w-full rounded-xl px-3 py-2.5 text-sm outline-none"
          style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
        />
      </Field>

      <Field label="Catatan" error={errors.notes}>
        <textarea
          value={form.notes}
          onChange={(e) => setForm((prev) => ({ ...prev, notes: e.target.value }))}
          placeholder="Opsional"
          rows={2}
          maxLength={300}
          className="w-full resize-none rounded-xl px-3 py-2.5 text-sm outline-none"
          style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
        />
      </Field>

      <div className="rounded-2xl p-3" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
        <div className="flex items-center gap-1.5 mb-1.5">
          <Info size={12} color={ACCENT} />
          <p className="text-[10px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            ESTIMASI NILAI SEKARANG
          </p>
        </div>
        <div className="flex items-center justify-between">
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {preview.hasRate ? `@ ${formatCurrency(preview.currentRate)} / ${meta.code}` : 'Kurs belum tersedia'}
          </p>
          <p className="text-sm font-bold font-mono" style={{ color: 'var(--text-primary)' }}>
            {preview.hasRate ? formatCurrency(preview.currentValue) : '—'}
          </p>
        </div>
        {preview.hasRate && preview.costBasis > 0 && (
          <p className="mt-1 text-[11px] font-semibold" style={{ color: preview.profitLoss >= 0 ? 'var(--accent)' : 'var(--red)' }}>
            {preview.profitLoss >= 0 ? '+' : ''}{formatCurrency(preview.profitLoss)} ({preview.profitLossPercent.toFixed(2)}%)
          </p>
        )}
      </div>
    </div>
  )
}

// ─── Main page ──────────────────────────────────────────────────────────────

export default function ValasPage() {
  const { data: holdings, loading, error, refetch } = useApiList<CurrencyHolding>(
    '/api/portfolio/currencies',
    { refreshMs: 60000 },
  )
  const {
    data: rates, loading: ratesLoading, error: ratesError, refetch: refetchRates,
  } = useApiData<FxRateMap>('/api/prices/fx', { refreshMs: 60000 })
  const { hidden } = useBalanceVisibility()

  const [showAdd, setShowAdd] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [form, setForm] = useState<FormState>(emptyForm)
  const addRequestIdRef = useRef(crypto.randomUUID())

  const [editTarget, setEditTarget] = useState<CurrencyHolding | null>(null)
  const [editForm, setEditForm] = useState<FormState>(emptyForm)
  const [editSaving, setEditSaving] = useState(false)
  const [editErrors, setEditErrors] = useState<Record<string, string>>({})

  const summary = useMemo(() => {
    let totalValue = 0, totalCost = 0, totalPnl = 0, count = 0
    for (const holding of holdings) {
      const rateInfo = rates?.[holding.currency]
      // Fall back to the purchase rate so a held position is never valued at
      // zero while a quote is missing; P&L stays hidden until a real rate exists.
      const metrics = computeCurrencyMetrics(holding.amount, holding.avgRate, rateInfo?.rate ?? holding.avgRate)
      totalValue += metrics.currentValue
      totalCost += metrics.costBasis
      totalPnl += rateInfo ? metrics.profitLoss : 0
      count++
    }
    return {
      totalValue,
      totalCost,
      totalPnl,
      pnlPct: totalCost > 0 ? (totalPnl / totalCost) * 100 : 0,
      count,
      missing: holdings.filter((holding) => !rates?.[holding.currency]?.rate).length,
    }
  }, [holdings, rates])

  const latestRateAt = useMemo(() => {
    const times = Object.values(rates || {})
      .map((rate) => (rate ? new Date(rate.updatedAt).getTime() : 0))
      .filter((value) => Number.isFinite(value) && value > 0)
    return times.length ? new Date(Math.max(...times)).toISOString() : null
  }, [rates])

  const anyStale = useMemo(
    () => Object.values(rates || {}).some((rate) => rate?.isStale),
    [rates],
  )

  const rateStatus = ratesError
    ? 'Kurs sedang tidak tersedia — nilai memakai kurs beli'
    : ratesLoading && !rates
      ? 'Memuat kurs…'
      : summary.missing > 0
        ? `${summary.missing} posisi memakai kurs beli`
        : anyStale
          ? 'Sebagian kurs tertunda — nilai mengikuti kurs terakhir'
          : latestRateAt
            ? `Kurs mid-market · ${formatDate(latestRateAt, 'dd MMM yyyy HH:mm')}`
            : 'Kurs mid-market'

  const validateForm = (value: FormState): Record<string, string> => {
    const next: Record<string, string> = {}
    if (!value.amount || !(Number(value.amount) > 0)) next.amount = 'Jumlah wajib diisi'
    if (!value.avgRate || !(Number(value.avgRate) > 0)) next.avgRate = 'Kurs beli wajib diisi'
    const parsed = validateCurrencyHoldingInput({
      currency: value.currency,
      amount: value.amount,
      avgRate: value.avgRate,
      buyDate: value.buyDate,
      notes: value.notes,
    })
    if (!parsed.ok && parsed.error.includes('Tanggal')) next.buyDate = parsed.error
    if (!parsed.ok && parsed.error.includes('Catatan')) next.notes = parsed.error
    return next
  }

  const handleAdd = async () => {
    const nextErrors = validateForm(form)
    if (Object.keys(nextErrors).length) { setErrors(nextErrors); return }
    setErrors({})
    setSaving(true)
    try {
      const res = await fetch('/api/portfolio/currencies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currency: form.currency,
          amount: form.amount,
          avgRate: form.avgRate,
          buyDate: form.buyDate || undefined,
          notes: form.notes,
          requestId: addRequestIdRef.current,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || 'Gagal menyimpan valas')
      toast.success('Valas berhasil ditambahkan! ✓')
      addRequestIdRef.current = crypto.randomUUID()
      setForm(emptyForm())
      setShowAdd(false)
      refetch()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan valas')
    } finally {
      setSaving(false)
    }
  }

  const openEdit = (holding: CurrencyHolding) => {
    setEditTarget(holding)
    setEditForm({
      currency: holding.currency,
      amount: String(holding.amount),
      avgRate: String(holding.avgRate),
      buyDate: holding.buyDate || '',
      notes: holding.notes || '',
    })
    setEditErrors({})
  }

  const handleEdit = async () => {
    if (!editTarget) return
    const nextErrors = validateForm(editForm)
    if (Object.keys(nextErrors).length) { setEditErrors(nextErrors); return }
    setEditErrors({})
    setEditSaving(true)
    try {
      const res = await fetch('/api/portfolio/currencies', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editTarget.id,
          currency: editForm.currency,
          amount: editForm.amount,
          avgRate: editForm.avgRate,
          buyDate: editForm.buyDate || '',
          notes: editForm.notes,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || 'Gagal memperbarui valas')
      toast.success('Valas diperbarui ✓')
      setEditTarget(null)
      refetch()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal memperbarui valas')
    } finally {
      setEditSaving(false)
    }
  }

  const handleDelete = (holding: CurrencyHolding) => {
    toastConfirm(`Hapus ${formatNumber(holding.amount, 2)} ${holding.currency}?`, async () => {
      const res = await fetch(`/api/portfolio/currencies?id=${encodeURIComponent(holding.id)}`, { method: 'DELETE' })
      const json = await res.json()
      if (!res.ok || !json.success) throw new Error(json.error || 'Gagal menghapus valas')
      toast.success('Valas dihapus')
      refetch()
    })
  }

  return (
    <div className="mx-auto max-w-2xl px-4 pb-8 pt-2">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Link href="/portfolio"
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{ background: 'var(--surface-3)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
            <ArrowLeft size={16} />
          </Link>
          <div>
            <h1 className="font-display font-bold text-xl" style={{ color: 'var(--text-primary)' }}>Valas</h1>
            <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Aset mata uang asing · {summary.count} posisi
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => { refetch(); refetchRates() }}
            className="w-9 h-9 rounded-xl flex items-center justify-center"
            style={{ background: 'var(--surface-3)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
            <RefreshCw size={15} />
          </button>
          <button onClick={() => { setForm(emptyForm()); setErrors({}); setShowAdd(true) }}
            className="h-9 px-3 rounded-xl flex items-center gap-1.5 text-xs font-semibold transition-all active:scale-95"
            style={{ background: ACCENT, color: '#1a1200', boxShadow: '0 6px 18px rgba(245,158,11,0.25)' }}>
            <Plus size={14} /> Tambah
          </button>
        </div>
      </div>

      {/* Summary */}
      <motion.div initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }}
        className="glass-hero p-5 mb-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs mb-1" style={{ color: 'var(--text-muted)' }}>Total Nilai Valas</p>
            <p className="text-2xl font-display font-bold" style={{ color: 'var(--text-primary)' }}>
              {hidden ? MASKED : formatCurrency(summary.totalValue)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Modal</p>
            <p className="text-xs font-semibold font-mono" style={{ color: 'var(--text-secondary)' }}>
              {hidden ? MASKED : formatCurrency(summary.totalCost)}
            </p>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            {summary.totalPnl >= 0
              ? <TrendingUp size={14} color="var(--accent)" />
              : <TrendingDown size={14} color="var(--red)" />}
            <span className="text-sm font-bold font-mono"
              style={{ color: summary.totalPnl >= 0 ? 'var(--accent)' : 'var(--red)' }}>
              {hidden ? MASKED : `${summary.totalPnl >= 0 ? '+' : ''}${formatCurrency(summary.totalPnl)}`}
            </span>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              ({summary.pnlPct >= 0 ? '+' : ''}{summary.pnlPct.toFixed(2)}%)
            </span>
          </div>
          <p className="text-[10px] text-right max-w-[190px]" style={{ color: ratesError || anyStale || summary.missing ? 'var(--warning)' : 'var(--text-muted)' }}>
            {rateStatus}
          </p>
        </div>
      </motion.div>

      {error && (
        <div className="mb-3 flex items-center gap-2 rounded-xl px-3 py-2"
          style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)' }}>
          <AlertCircle size={13} color="var(--red)" />
          <p className="text-[11px]" style={{ color: 'var(--red)' }}>Gagal memuat data valas.</p>
        </div>
      )}

      {/* Holdings */}
      {loading ? (
        <div className="space-y-3">{[...Array(2)].map((_, i) => <SkeletonCard key={i} style={{ height: 120 }} />)}</div>
      ) : holdings.length === 0 ? (
        <div className="glass-card">
          <EmptyHint
            icon="💱"
            title="Belum ada aset valas"
            description="Catat kepemilikan USD, SGD, EUR, JPY, GBP, atau AUD dan pantau nilainya dalam Rupiah."
            primaryCta={{ label: 'Tambah Valas', onClick: () => { setForm(emptyForm()); setErrors({}); setShowAdd(true) } }}
          />
        </div>
      ) : (
        <div className="space-y-3">
          {holdings.map((holding) => {
            const meta = fxCurrencyMeta(holding.currency)
            const rateInfo = rates?.[holding.currency]
            const metrics = computeCurrencyMetrics(holding.amount, holding.avgRate, rateInfo?.rate ?? holding.avgRate)
            return (
              <motion.div key={holding.id} layout initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                className="glass-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl flex items-center justify-center text-xl flex-shrink-0"
                      style={{ background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.18)' }}>
                      {meta.flag}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="font-bold" style={{ color: 'var(--text-primary)' }}>{holding.currency}</p>
                        <p className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>{meta.name}</p>
                      </div>
                      <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {hidden ? MASKED : `${formatNumber(holding.amount, 4)} ${holding.currency}`}
                        {' · '}beli {hidden ? MASKED : `${formatCurrency(holding.avgRate)}/unit`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button onClick={() => openEdit(holding)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center"
                      style={{ background: 'rgba(245,158,11,0.10)', color: ACCENT, border: '1px solid rgba(245,158,11,0.18)' }}>
                      <Pencil size={12} />
                    </button>
                    <button onClick={() => handleDelete(holding)}
                      className="w-7 h-7 rounded-lg flex items-center justify-center"
                      style={{ background: 'var(--red-dim)', color: 'var(--red)' }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                <div className="mt-3 flex items-end justify-between gap-3">
                  <div>
                    <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Nilai sekarang</p>
                    <p className="text-base font-bold font-mono" style={{ color: 'var(--text-primary)' }}>
                      {hidden ? MASKED : formatCurrency(metrics.currentValue)}
                    </p>
                    <p className="text-[10px] mt-0.5" style={{ color: rateInfo?.isStale ? 'var(--warning)' : 'var(--text-muted)' }}>
                      {rateInfo
                        ? `@ ${formatCurrency(rateInfo.rate)} / ${holding.currency}${rateInfo.isStale ? ' · tertunda' : ''}`
                        : 'Kurs belum tersedia · nilai memakai kurs beli'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>Unrealized P&L</p>
                    {rateInfo ? (
                      <p className="text-sm font-bold font-mono"
                        style={{ color: metrics.profitLoss >= 0 ? 'var(--accent)' : 'var(--red)' }}>
                        {hidden ? MASKED : `${metrics.profitLoss >= 0 ? '+' : ''}${formatCurrency(metrics.profitLoss)}`}
                      </p>
                    ) : (
                      <p className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>—</p>
                    )}
                    {rateInfo && (
                      <p className="text-[10px]" style={{ color: metrics.profitLoss >= 0 ? 'var(--accent)' : 'var(--red)' }}>
                        ({metrics.profitLossPercent >= 0 ? '+' : ''}{metrics.profitLossPercent.toFixed(2)}%)
                      </p>
                    )}
                  </div>
                </div>

                {holding.notes && (
                  <p className="mt-2 text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                    {holding.notes}
                  </p>
                )}
              </motion.div>
            )
          })}
        </div>
      )}

      <p className="mt-4 px-1 text-[10px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        Nilai memakai kurs mid-market (indikatif), bukan harga jual/beli bank. Harga cash di bank bisa berbeda 1–3%.
      </p>

      {/* Add modal */}
      <AnimatePresence>
        {showAdd && (
          <ModalShell title="Tambah Valas" onClose={() => { setShowAdd(false); setErrors({}) }}>
            <CurrencyFormBody form={form} setForm={setForm} errors={errors} rates={rates} rateLoading={ratesLoading} />
            <div className="px-5 pb-7">
              <button onClick={handleAdd} disabled={saving}
                className="w-full py-3.5 rounded-2xl font-semibold text-white transition-all active:scale-[0.98]"
                style={{
                  background: saving ? 'rgba(245,158,11,0.4)' : 'linear-gradient(135deg, #fbbf24, #d97706)',
                  boxShadow: saving ? 'none' : '0 4px 16px rgba(245,158,11,0.28)',
                  cursor: saving ? 'not-allowed' : 'pointer',
                  fontFamily: 'var(--font-space)',
                }}>
                {saving
                  ? <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin mx-auto" />
                  : '💾 Simpan Valas'}
              </button>
            </div>
          </ModalShell>
        )}
      </AnimatePresence>

      {/* Edit modal */}
      <AnimatePresence>
        {editTarget && (
          <ModalShell title={`Edit ${editTarget.currency}`} onClose={() => setEditTarget(null)}>
            <CurrencyFormBody form={editForm} setForm={setEditForm} errors={editErrors} rates={rates} rateLoading={ratesLoading} />
            <div className="px-5 pb-7">
              <button onClick={handleEdit} disabled={editSaving}
                className="w-full py-3.5 rounded-2xl font-semibold text-white transition-all active:scale-[0.98]"
                style={{
                  background: editSaving ? 'rgba(245,158,11,0.4)' : 'linear-gradient(135deg, #fbbf24, #d97706)',
                  boxShadow: editSaving ? 'none' : '0 4px 16px rgba(245,158,11,0.28)',
                  cursor: editSaving ? 'not-allowed' : 'pointer',
                  fontFamily: 'var(--font-space)',
                }}>
                {editSaving
                  ? <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin mx-auto" />
                  : '💾 Simpan Perubahan'}
              </button>
            </div>
          </ModalShell>
        )}
      </AnimatePresence>
    </div>
  )
}
