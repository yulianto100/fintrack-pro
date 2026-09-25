import Link from 'next/link'

export default function NotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center px-4" style={{ background: 'var(--bg, #061510)' }}>
      <div className="w-full max-w-sm rounded-2xl p-6 text-center" style={{ background: 'var(--surface, #0c231a)', border: '1px solid rgba(62,207,142,0.18)' }}>
        <div className="text-4xl mb-3">🧭</div>
        <h1 className="text-lg font-bold mb-1" style={{ color: 'var(--text-primary, #e8fff5)' }}>
          Halaman tidak ditemukan
        </h1>
        <p className="text-sm mb-5" style={{ color: 'var(--text-secondary, #8fb3a3)' }}>
          Halaman yang kamu cari tidak ada atau sudah dipindahkan.
        </p>
        <Link
          href="/"
          className="inline-block px-4 py-2 rounded-xl text-sm font-semibold"
          style={{ background: '#3ECF8E', color: '#061510' }}
        >
          Kembali ke Dashboard
        </Link>
      </div>
    </div>
  )
}
