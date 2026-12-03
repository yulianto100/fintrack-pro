'use client'

import { useEffect } from 'react'
import { toast, ToastBar, resolveValue, useToaster } from 'react-hot-toast'

export function AppToaster() {
  const { toasts } = useToaster({
    duration: 4000,
    success: { duration: 3000, iconTheme: { primary: '#22C55E', secondary: '#fff' } },
    error: { iconTheme: { primary: '#F87171', secondary: '#fff' } },
    style: {
      background: 'var(--surface-close)', color: 'var(--text-primary)',
      border: '1px solid var(--border)', borderRadius: '12px',
      fontFamily: 'var(--font-space)', fontSize: '0.875rem',
    },
  })
  useEffect(() => {
    const seen = new Set<string>()
    for (const item of toasts) {
      if (!item.visible || item.type === 'custom' || typeof item.message !== 'string') continue
      const key = `${item.type}:${item.message}`
      if (seen.has(key)) toast.dismiss(item.id)
      else seen.add(key)
    }
  }, [toasts])

  return (
    <div data-rht-toaster="" className="fixed inset-x-3 z-[9999] flex flex-col items-center gap-2 pointer-events-none"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 12px)' }}>
      {toasts.filter(item => item.visible).map(item => (
        <div key={item.id} {...(item.type === 'custom' ? item.ariaProps : {})} className="flex min-w-0 max-w-full items-center gap-1 pointer-events-auto">
          <div className="min-w-0">{item.type === 'custom' ? resolveValue(item.message, item) : <ToastBar toast={item} style={{ opacity: 1 }} />}</div>
          <button type="button" aria-label="Tutup notifikasi" onClick={() => toast.dismiss(item.id)}
            className="h-11 w-11 shrink-0 rounded-full text-lg"
            style={{ background: 'var(--surface-close)', color: 'var(--text-primary)', border: '1px solid var(--border)' }}>×</button>
        </div>
      ))}
    </div>
  )
}
