'use client'

import { useMemo } from 'react'
import { useBalanceVisibility } from '@/hooks/useBalanceVisibility'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import type { Transaction, BudgetStatus } from '@/types'
import { getBudgetPace, type PaceStatus } from '@/lib/budget-pace'
import { dashboardColors, dashboardRadius } from './dashboardTokens'

const TONE: Record<PaceStatus, { bg: string; text: string; border: string }> = {
  critical: { bg: 'rgba(251,113,133,0.12)', text: '#FB7185', border: 'rgba(251,113,133,0.28)' },
  over_pace: { bg: 'rgba(251,191,36,0.12)', text: '#FBBF24', border: 'rgba(251,191,36,0.28)' },
  warn: { bg: 'rgba(45,212,191,0.10)', text: '#2DD4BF', border: 'rgba(45,212,191,0.24)' },
  on_track: { bg: 'rgba(34,197,94,0.08)', text: '#4ADE80', border: 'rgba(34,197,94,0.22)' },
  no_data: { bg: 'rgba(148,163,184,0.08)', text: '#94A3B8', border: 'rgba(148,163,184,0.22)' },
}

export function BudgetPaceGuard({ transactions, budgets }: { transactions: Transaction[]; budgets: BudgetStatus[] }) {
  const { hidden } = useBalanceVisibility()
  const now = useMemo(() => new Date(), [])
  const paces = useMemo(() => getBudgetPace(budgets, transactions, now), [budgets, transactions, now])
  const actionable = useMemo(() => paces.filter((p) => p.status === 'critical' || p.status === 'over_pace' || p.status === 'warn'), [paces])

  if (hidden || actionable.length === 0) return null

  const first = actionable[0]
  const tone = TONE[first.status]
  const extra = actionable.length - 1

  return (
    <section className="space-y-1.5">
      <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: dashboardColors.muted }}>Budget</p>

      <div className="glass-card overflow-hidden" style={{ borderRadius: dashboardRadius.cardSm }}>
        <div className="flex items-center gap-2.5 px-3 py-2.5">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ background: TONE[first.status].bg, color: TONE[first.status].text }}>
            <span className="text-[13px]">{first.categoryIcon}</span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-[13px] font-semibold leading-snug" style={{ color: dashboardColors.text }}>{first.categoryName}</p>
              <p className="shrink-0 text-[11px] font-bold" style={{ color: tone.text }}>
                {first.projectedOver > 0 ? `+${first.projectedOver.toLocaleString('id-ID')}` : 'On-track'}
              </p>
            </div>
            <p className="mt-0.5 line-clamp-1 text-[10px] leading-snug" style={{ color: dashboardColors.muted }}>
              {first.message}{extra > 0 ? ` · +${extra} lagi` : ''}
            </p>
          </div>
        </div>
        <Link
          href="/goals?tab=budget"
          className="flex items-center justify-center gap-1 py-2 text-[11px] font-semibold"
          style={{ color: tone.text, background: tone.bg }}
        >
          Atur budget <ChevronRight size={12} />
        </Link>
      </div>
    </section>
  )
}
