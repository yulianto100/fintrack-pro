'use client'

import { useMemo } from 'react'
import { useBalanceVisibility } from '@/hooks/useBalanceVisibility'
import Link from 'next/link'
import { CalendarClock, ChevronRight } from 'lucide-react'
import { useApiList } from '@/hooks/useApiData'
import type { RecurringTransaction } from '@/types'
import { getRecurringDue } from '@/lib/recurring-guard'
import { formatCurrency } from '@/lib/utils'
import { dashboardColors, dashboardRadius } from './dashboardTokens'

const TONE = {
  overdue: { bg: 'rgba(251,113,133,0.12)', border: 'rgba(251,113,133,0.26)', text: '#FB7185' },
  due: { bg: 'rgba(251,191,36,0.12)', border: 'rgba(251,191,36,0.26)', text: '#FBBF24' },
  upcoming: { bg: 'rgba(45,212,191,0.10)', border: 'rgba(45,212,191,0.22)', text: '#2DD4BF' },
}

export function RecurringDueGuard() {
  const { hidden } = useBalanceVisibility()
  const { data: recurring } = useApiList<RecurringTransaction>('/api/recurring-transactions', { refreshMs: 60000 })
  const now = useMemo(() => new Date(), [])
  const due = useMemo(() => getRecurringDue(recurring, now), [recurring, now])
  if (due.length === 0) return null

  const first = due[0]
  const tone = TONE[first.status]
  const amountTone = first.type === 'income' ? dashboardColors.income : dashboardColors.expense
  const extra = due.length - 1

  return (
    <section className="space-y-1.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: dashboardColors.muted }}>Jatuh tempo</p>
      <div className="glass-card overflow-hidden" style={{ borderRadius: dashboardRadius.cardSm }}>
        <div className="flex items-center gap-2.5 px-3 py-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: tone.bg, color: tone.text }}>
            {first.categoryIcon ? <span className="text-[13px]">{first.categoryIcon}</span> : <CalendarClock size={15} strokeWidth={2.2} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-[13px] font-semibold leading-snug" style={{ color: dashboardColors.text }}>{first.description}</p>
              <p className="shrink-0 text-[11px] font-bold" style={{ color: amountTone }}>{hidden ? '••••••' : formatCurrency(first.amount).replace(/\s/g, '')}</p>
            </div>
            <p className="mt-0.5 line-clamp-1 text-[10px] leading-snug" style={{ color: dashboardColors.muted }}>
              {first.daysLabel} · {first.categoryName || 'Transaksi berulang'}{extra > 0 ? ` · +${extra} lagi` : ''}
            </p>
          </div>
        </div>
        <Link
          href="/settings?section=recurring"
          className="flex items-center justify-center gap-1 py-2 text-[11px] font-semibold"
          style={{ color: tone.text, background: tone.bg, borderTop: `1px solid ${tone.border}` }}
        >
          Kelola recurring <ChevronRight size={12} />
        </Link>
      </div>
    </section>
  )
}
