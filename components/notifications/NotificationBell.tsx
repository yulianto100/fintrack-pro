'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { Bell } from 'lucide-react'
import { useApiList } from '@/hooks/useApiData'
import { NotificationCenter } from './NotificationCenter'
import type { Notification } from '@/types'

export function NotificationBell() {
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const { data: notifications } = useApiList<Notification>('/api/notifications', { refreshMs: 30000, refreshEvents: ['fintrack:notifications-updated'] })
  const unread = notifications.filter((notification) => !notification.read).length

  // The bell lives inside <header>, which applies `backdrop-filter` for the
  // glass effect. A backdrop-filter (like transform/filter) turns the header
  // into the containing block for `position: fixed` descendants — the drawer
  // and its backdrop were being clamped to the header's own box (~nav height)
  // instead of the viewport, so the panel appeared cut off after the filter
  // chips and the dark backdrop only covered the header strip. Render both
  // through a portal on <body> so they escape the header's containing block.
  useEffect(() => { setMounted(true) }, [])

  return (
    <>
      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={() => setOpen(true)}
        className="relative flex h-9 w-9 items-center justify-center rounded-full"
        style={{ background: 'var(--surface-2)', color: 'var(--text-primary)' }}
        aria-label="Buka aktivitas"
      >
        <Bell size={18} />
        {unread > 0 && (
          <span
            className="absolute -right-0.5 -top-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9px] font-bold ring-2"
            style={{ background: 'var(--red)', color: '#fff', ['--tw-ring-color' as string]: 'var(--surface-header)' }}
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </motion.button>
      {mounted && createPortal(
        <NotificationCenter open={open} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  )
}
