'use client'

import { useState } from 'react'
import { reconcileBalance } from '@/lib/reconcile-balance'

const money = (value: number) => new Intl.NumberFormat('id-ID', {
  style: 'currency', currency: 'IDR', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(value)

export function BalanceReconciliation({ balance, hidden, unavailable = false }: { balance: number; hidden: boolean; unavailable?: boolean }) {
  const [actual, setActual] = useState('')
  const difference = reconcileBalance(actual, balance)
  return (
    <details className="glass-card mx-4 p-4 mb-6">
      <summary className="font-semibold cursor-pointer">Cocokkan saldo</summary>
      <p className="text-xs mt-3">Bandingkan saldo rekening asli saat ini dengan saldo tercatat. Tidak menyimpan angka atau menyesuaikan saldo otomatis.</p>
      {unavailable ? <p role="status" className="text-sm">Saldo terbaru belum tersedia. Muat ulang sebelum mencocokkan.</p> : hidden ? <p className="text-sm">Tampilkan saldo untuk menggunakan pemeriksaan ini.</p> : (
        <>
          <div className="text-sm mb-2">Saldo tercatat: <strong>{money(balance)}</strong></div>
          <label className="block text-sm">Saldo rekening asli (Rp)
            <input type="number" step="0.01" className="input-glass mt-1" value={actual}
              onChange={event => setActual(event.target.value)} placeholder="0" />
          </label>
          <div role="status" className="text-sm mt-3">
            {difference === null ? (actual ? 'Masukkan angka valid, maksimal dua angka desimal.' : 'Masukkan saldo asli untuk melihat selisih.') :
              difference === 0 ? 'Saldo cocok.' : `Saldo asli ${difference > 0 ? 'lebih tinggi' : 'lebih rendah'} ${money(Math.abs(difference))} dari catatan. Periksa transaksi, biaya, atau saldo awal; belum ada perubahan data.`}
          </div>
        </>
      )}
    </details>
  )
}
