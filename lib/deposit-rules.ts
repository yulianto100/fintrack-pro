// ============================================================
// FINUVO — Deposit input validation rules
// ============================================================
// Bunga deposito 0% adalah nilai VALID (deposito tanpa bunga / bunga belum
// diketahui). Guard round-10 memakai `<= 0` untuk semua field dan memblokir
// setiap deposito tanpa bunga dengan pesan generik "Gagal menambahkan deposito".
// Zero imports on purpose — the regression suite compiles this file standalone.

export interface NumericCheck {
  ok: boolean
  value: number
  error?: string
}

function toNumber(raw: unknown, integer: boolean): number {
  if (typeof raw === 'number') return integer ? Math.trunc(raw) : raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    return integer ? parseInt(raw, 10) : parseFloat(raw)
  }
  return NaN
}

/** Nominal wajib angka > 0. */
export function checkDepositNominal(raw: unknown): NumericCheck {
  const value = toNumber(raw, false)
  if (!Number.isFinite(value)) return { ok: false, value: NaN, error: 'Nominal harus angka' }
  if (value <= 0) return { ok: false, value: NaN, error: 'Nominal harus lebih dari 0' }
  return { ok: true, value }
}

/** Bunga boleh 0 (deposito tanpa bunga); hanya negatif / bukan angka ditolak. */
export function checkDepositRate(raw: unknown): NumericCheck {
  const value = toNumber(raw, false)
  if (!Number.isFinite(value)) return { ok: false, value: NaN, error: 'Bunga harus angka (isi 0 jika tanpa bunga)' }
  if (value < 0) return { ok: false, value: NaN, error: 'Bunga tidak boleh negatif' }
  return { ok: true, value }
}

/** Tenor minimal 1 bulan. */
export function checkDepositTenor(raw: unknown): NumericCheck {
  const value = toNumber(raw, true)
  if (!Number.isFinite(value)) return { ok: false, value: NaN, error: 'Tenor harus angka bulan' }
  if (value <= 0) return { ok: false, value: NaN, error: 'Tenor minimal 1 bulan' }
  return { ok: true, value }
}
