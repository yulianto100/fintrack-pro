'use client'

import { useState } from 'react'
import type { Transaction } from '@/types'
import { getMonthlyReport } from '@/lib/monthly-report'
import { todayDateKey } from '@/lib/date-key'
import { formatCurrency } from '@/lib/utils'

export function MonthlyReport({ transactions, hidden, loading, error }: {
  transactions: Transaction[]; hidden: boolean; loading: boolean; error: string | null
}) {
  const [month, setMonth] = useState(todayDateKey().slice(0, 7))
  const report = getMonthlyReport(transactions, month)
  const money = (value: number) => hidden ? '••••••' : formatCurrency(value)
  return (
    <details className="glass-card p-4">
      <summary className="cursor-pointer font-semibold">Laporan bulanan</summary>
      <label className="block text-sm mt-3">Bulan laporan
        <input type="month" className="input-glass mt-1" value={month} onChange={event => {
          if (/^\d{4}-(0[1-9]|1[0-2])$/.test(event.target.value)) setMonth(event.target.value)
        }} />
      </label>
      {loading || error ? <p role="status">{error ? 'Laporan tidak tersedia. Coba muat ulang.' : 'Memuat riwayat…'}</p> : (
        <div className="space-y-2 text-sm mt-3">
          <div>Pemasukan: <strong>{money(report.income)}</strong></div>
          <div>Pengeluaran: <strong>{money(report.expense)}</strong></div>
          <div>Selisih pemasukan − pengeluaran: <strong>{money(report.balance)}</strong></div>
          <div>Pengeluaran {report.previousMonth}: <strong>{money(report.previousExpense)}</strong></div>
          <div>{hidden ? 'Perubahan: ••••••' : report.expenseChange === null ? 'Perbandingan belum tersedia: pengeluaran bulan sebelumnya nol.' : `Perubahan pengeluaran: ${report.expenseChange >= 0 ? '+' : ''}${report.expenseChange.toFixed(1)}%`}</div>
          <div>Kategori terbesar: {hidden ? '••••••' : report.topCategory ? `${report.topCategory.name} · ${money(report.topCategory.amount)}` : 'Belum ada pengeluaran.'}</div>
          <p className="text-xs mb-0">Tidak termasuk transfer, pembayaran kartu, atau pokok piutang. Ini ringkasan transaksi, bukan saldo rekening.</p>
        </div>
      )}
    </details>
  )
}
