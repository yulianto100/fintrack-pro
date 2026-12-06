'use client'

import { useState } from 'react'
import toast from 'react-hot-toast'
import { downloadFinancialBackup } from '@/lib/download-backup'

type Preview = { revision: string; conflicts: string[]; missing: number; counts: Record<string, number> }

export function FinancialBackup() {
  const [archive, setArchive] = useState<unknown>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [filename, setFilename] = useState('')

  async function download() {
    setBusy(true)
    try {
      const blob = await downloadFinancialBackup()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `finuvo-data-keuangan-${new Date().toISOString().slice(0, 10)}.json`
      anchor.click()
      URL.revokeObjectURL(url)
      toast.success(blob.size > 3 * 1024 * 1024
        ? 'Arsip lengkap diunduh. File di atas 3 MB belum dapat dipulihkan otomatis; simpan secara privat.'
        : 'Backup data keuangan diunduh. Simpan file secara privat.')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Backup gagal') }
    finally { setBusy(false) }
  }

  async function inspect(file: File) {
    setArchive(null); setPreview(null); setConfirmation(''); setFilename('')
    if (file.size > 3 * 1024 * 1024) { toast.error('Batas backup 3 MB; file tidak dipotong sebagian'); return }
    setBusy(true)
    try {
      const backup: unknown = JSON.parse(await file.text())
      const response = await fetch('/api/backup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview', backup }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Backup tidak valid')
      setArchive(backup); setPreview(result.data); setFilename(file.name)
    } catch (error) { toast.error(error instanceof Error ? error.message : 'File backup tidak valid') }
    finally { setBusy(false) }
  }

  async function restore() {
    if (!archive || !preview || busy || preview.conflicts.length || !preview.missing || confirmation !== 'PULIHKAN') return
    setBusy(true)
    try {
      const response = await fetch('/api/backup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore', backup: archive, revision: preview.revision, confirmation }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Pemulihan ditolak; ulangi preview')
      toast.success(`${result.data.restored} record dipulihkan tanpa menimpa data`)
      setArchive(null); setPreview(null); setConfirmation(''); setFilename('')
      window.dispatchEvent(new CustomEvent('fintrack:wallet-updated'))
      window.dispatchEvent(new CustomEvent('fintrack:transactions-updated'))
    } catch (error) {
      setPreview(null); setConfirmation('')
      toast.error(error instanceof Error ? error.message : 'Pemulihan gagal; ulangi preview')
    } finally { setBusy(false) }
  }

  return (
    <section className="glass-card p-5 space-y-3" aria-labelledby="financial-backup-title">
      <h2 id="financial-backup-title" className="font-semibold" style={{ color: 'var(--text-primary)' }}>Backup data keuangan</h2>
      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        Rekening dan saldo awal, transaksi, kartu, lima jenis investasi, piutang/cicilan, tagihan, budget,
        target, jadwal berulang, notifikasi dan penanda pembayaran. ID serta hubungan data dipertahankan.
      </p>
      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
        File berisi data keuangan pribadi, bukan file terenkripsi. Password, sesi, profil login dan file struk/foto
        di Storage tidak disertakan; struk yang tersimpan langsung di database ikut utuh. Unduhan maksimal 32 MB;
        preview/pemulihan otomatis tetap maksimal 3 MB. Arsip lebih besar hanya untuk penyimpanan/pemulihan terkontrol.
        Simpan di tempat aman. Hanya untuk akun asal; rotasi kunci server dapat membuat backup lama tidak dapat diverifikasi.
      </p>
      <button type="button" onClick={download} disabled={busy} className="btn-primary w-full py-3 disabled:opacity-50">
        {busy ? 'Memproses…' : 'Unduh backup data keuangan'}
      </button>
      <label htmlFor="financial-backup-file" className="block text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Pilih file untuk preview pemulihan</label>
      <input id="financial-backup-file" type="file" accept=".json,application/json" disabled={busy}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void inspect(file) }}
        className="block w-full text-xs" />
      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
        Preview tidak mengubah data. Pemulihan hanya menambah record yang hilang. Nilai berbeda atau record baru akan memblokir seluruh pemulihan; tidak ada mode timpa paksa.
        Referensi historis yang sudah terhapus tetap diarsipkan apa adanya, tetapi dapat memblokir pemulihan.
      </p>
      {preview && (
        <div className="rounded-xl p-3 space-y-2" style={{ background: 'var(--surface-3)' }} aria-live="polite">
          <p className="text-sm font-semibold break-all" style={{ color: 'var(--text-primary)' }}>{filename}</p>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{preview.missing} record hilang dapat dipulihkan · {preview.conflicts.length} konflik</p>
          <details className="text-xs" style={{ color: 'var(--text-muted)' }}>
            <summary className="cursor-pointer">Jumlah record per kelompok</summary>
            <ul>{Object.entries(preview.counts).map(([group, count]) => <li key={group}>{group}: {count}</li>)}</ul>
          </details>
          {preview.conflicts.length > 0 ? (
            <div className="text-xs" style={{ color: 'var(--red)' }}>
              <p>Pemulihan diblokir. Data saat ini berbeda; tidak ada data ditimpa.</p>
              <ul className="break-all">{preview.conflicts.map((conflict) => <li key={conflict}>{conflict}</li>)}</ul>
            </div>
          ) : preview.missing === 0 ? (
            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>Data sudah lengkap dan identik. Tidak perlu dipulihkan.</p>
          ) : (
            <>
              <label htmlFor="financial-backup-confirm" className="block text-xs" style={{ color: 'var(--text-primary)' }}>Ketik PULIHKAN untuk menambah data yang hilang</label>
              <input id="financial-backup-confirm" className="input-glass w-full" autoComplete="off" value={confirmation} disabled={busy}
                onChange={(event) => setConfirmation(event.target.value)} />
              <button type="button" onClick={restore} disabled={busy || confirmation !== 'PULIHKAN'} className="btn-primary w-full py-3 disabled:opacity-50">Konfirmasi pemulihan</button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
