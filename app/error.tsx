'use client'

import { useEffect } from 'react'
import Link from 'next/link'

// Route-level error boundary — without this a render error blanked the whole
// app (no app/error.tsx existed at all).
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error('[finuvo] render error:', error)
  }, [error])

  return (
    <div className="min-h-screen flex items-center justify-center px-4" style={{ background: '#061510' }}>
      <div className="w-full max-w-sm rounded-2xl p-6 text-center" style={{ background: '#0c231a', border: '1px solid rgba(62,207,142,0.18)' }}>
        <div className="text-4xl mb-3">⚠️</div>
        <h1 className="text-lg font-bold mb-1" style={{ color: '#e8fff5' }}>Ada yang error nih</h1>
        <p className="text-sm mb-5" style={{ color: '#8fb3a3' }}>
          Halaman gagal dimuat. Data kamu tetap aman.
        </p>
        <div className="flex gap-2 justify-center">
          <button
            onClick={() => reset()}
            className="px-4 py-2 rounded-xl text-sm font-semibold"
            style={{ background: '#3ECF8E', color: '#061510' }}
          >
            Coba lagi
          </button>
          <Link
            href="/"
            className="px-4 py-2 rounded-xl text-sm font-semibold"
            style={{ background: 'rgba(62,207,142,0.12)', color: '#3ECF8E' }}
          >
            Ke Dashboard
          </Link>
        </div>
      </div>
    </div>
  )
}
