'use client'

// Catches errors thrown by the ROOT LAYOUT itself (error.tsx can't). Renders
// its own <html>/<body>, so styling must be inline-only — globals.css is not
// loaded at this level.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <html lang="id">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#061510',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 360,
            padding: 24,
            margin: 16,
            borderRadius: 16,
            background: '#0c231a',
            border: '1px solid rgba(62,207,142,0.18)',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 36, marginBottom: 12 }}>⚠️</div>
          <h1 style={{ fontSize: 17, fontWeight: 700, color: '#e8fff5', margin: '0 0 6px' }}>
            Aplikasi gagal dimuat
          </h1>
          <p style={{ fontSize: 13, color: '#8fb3a3', margin: '0 0 18px', lineHeight: 1.5 }}>
            Terjadi error fatal. Data kamu tetap aman — coba muat ulang.
          </p>
          <button
            onClick={() => reset()}
            style={{
              padding: '10px 18px',
              borderRadius: 12,
              border: 'none',
              background: '#3ECF8E',
              color: '#061510',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Coba lagi
          </button>
        </div>
      </body>
    </html>
  )
}
