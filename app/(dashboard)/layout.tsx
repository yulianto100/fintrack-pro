'use client'
import { useSession } from 'next-auth/react'
import { useRouter, usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import Link from 'next/link'
import Image from 'next/image'
import { LayoutDashboard, ArrowLeftRight, TrendingUp, Target, Wallet, HandCoins } from 'lucide-react'
import { NotificationBell } from '@/components/notifications/NotificationBell'
import { useDarkMode } from '@/hooks/useDarkMode'
import { usePullToRefresh } from '@/hooks/usePullToRefresh'
import { PullIndicator } from '@/components/shared/PullIndicator'
import { RefreshProvider, useRefreshContext } from './refresh-context'

/**
 * Navigation tabs.
 * NOTE: Budget is no longer a top-level nav item.
 * It lives as a tab inside /goals (the unified Financial Planning page).
 * The /budget route still works (it redirects to /goals?tab=budget).
 */
const NAV_TABS = [
  { href: '/',             icon: LayoutDashboard, label: 'Home'       },
  { href: '/transactions', icon: ArrowLeftRight,  label: 'Transaksi'  },
  { href: '/portfolio',    icon: TrendingUp,      label: 'Aset'       },
  { href: '/goals',        icon: Target,          label: 'Target'     },
  { href: '/piutang',      icon: HandCoins,       label: 'Piutang'    },
  { href: '/akun',         icon: Wallet,          label: 'Akun'       },
]

function DashboardShell({ children }: { children: React.ReactNode }) {
  const { data: session, status } = useSession()
  const router   = useRouter()
  const pathname = usePathname()
  useDarkMode()
  const { trigger } = useRefreshContext()
  const { containerRef, pullDistance, refreshing, threshold } = usePullToRefresh({ onRefresh: trigger })

  const reservesFloatingControls =
    pathname === '/' ||
    pathname.startsWith('/transactions') ||
    pathname.startsWith('/portfolio') ||
    pathname.startsWith('/akun') ||
    pathname.startsWith('/goals') ||
    pathname.startsWith('/piutang')
  const bottomControlReserve = reservesFloatingControls
    ? 'calc(var(--bottom-nav-height) + env(safe-area-inset-bottom, 0px) + 112px)'
    : 'calc(var(--bottom-nav-height) + env(safe-area-inset-bottom, 0px) + 24px)'

  const [avatarFailed, setAvatarFailed] = useState(false)
  const [profileAvatar, setProfileAvatar] = useState('')

  useEffect(() => {
    if (status === 'unauthenticated') router.replace('/login')
  }, [status, router])
  useEffect(() => {
    setAvatarFailed(false)
  }, [profileAvatar, session?.user?.image])

  useEffect(() => {
    if (!session?.user?.id) return
    let cancelled = false

    fetch('/api/profile/me')
      .then((response) => response.ok ? response.json() : null)
      .then((json) => {
        const image = json?.success && typeof json.data?.image === 'string' ? json.data.image : ''
        if (!cancelled) setProfileAvatar(image)
      })
      .catch(() => {
        if (!cancelled) setProfileAvatar('')
      })

    return () => { cancelled = true }
  }, [session?.user?.id, pathname])

  if (status === 'loading') {
    return (
      <div
        className="min-h-dvh flex flex-col items-center justify-center"
        style={{ background: '#050E08' }}
      >
        <div className="relative flex items-center justify-center">
          <div
            className="absolute rounded-[36px] animate-pulse"
            style={{
              width: 180, height: 180,
              background: 'radial-gradient(circle, rgba(34,197,94,0.18) 0%, transparent 70%)',
            }}
          />
          <div
            className="relative rounded-[32px] overflow-hidden"
            style={{
              width: 140, height: 140,
              boxShadow: '0 0 60px rgba(34,197,94,0.25), 0 0 120px rgba(34,197,94,0.10)',
            }}
          >
            <Image
              src="/icons/icon-512x512.png"
              alt="Finuvo"
              width={140}
              height={140}
              className="object-cover w-full h-full"
              priority
            />
          </div>
        </div>
        <p
          className="mt-6 text-xl font-display font-bold"
          style={{ color: 'var(--accent)', letterSpacing: 0 }}
        >
          Finuvo
        </p>
        <div className="relative w-6 h-6 mt-5">
          <div className="absolute inset-0 rounded-full border-2" style={{ borderColor: 'rgba(34,197,94,0.12)' }} />
          <div
            className="absolute inset-0 rounded-full border-2 border-t-transparent animate-spin"
            style={{ borderColor: 'var(--accent)' }}
          />
        </div>
      </div>
    )
  }

  if (!session) return null

  const sessionAvatar = avatarFailed ? '' : profileAvatar || session.user?.image || ''
  const shouldSkipAvatarOptimization = sessionAvatar.startsWith('/api/profile/avatar') || sessionAvatar.startsWith('data:image/')

  return (
    <div className="dashboard-shell overflow-hidden flex flex-col" style={{ background: 'var(--surface-0)' }}>
      {/* Header and dock share the shell; only main scrolls. */}
      <header
        className="relative shrink-0 z-40 flex items-center justify-between px-4"
        style={{
          height:              'calc(var(--nav-height) + env(safe-area-inset-top, 0px))',
          paddingTop:          'env(safe-area-inset-top, 0px)',
          background:          'var(--surface-chrome)',
          borderBottom:        '1px solid var(--border)',
        }}
      >
        {/* Logo */}
        <Link href="/" className="flex items-center gap-2 select-none">
          <div
            className="w-8 h-8 rounded-xl overflow-hidden flex-shrink-0"
            style={{ boxShadow: '0 0 0 1px rgba(34,197,94,0.25)' }}
          >
            <Image
              src="/icons/icon-header-64.png"
              alt="Finuvo"
              width={32}
              height={32}
              className="object-cover w-full h-full"
            />
          </div>
          <span
            className="font-display font-bold text-base"
            style={{ color: 'var(--accent)', letterSpacing: 0 }}
          >
            Finuvo
          </span>
        </Link>

        {/* Notification + Avatar */}
        <div className="flex items-center gap-2">
          <NotificationBell />
          <Link href="/settings">
            <div
              className="w-9 h-9 rounded-full overflow-hidden transition-transform duration-150 active:scale-95"
              style={{ boxShadow: '0 0 0 2px var(--accent)' }}
            >
              {sessionAvatar ? (
                <Image
                  src={sessionAvatar}
                  alt="avatar"
                  width={36}
                  height={36}
                  unoptimized={shouldSkipAvatarOptimization}
                  onError={() => setAvatarFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center text-sm font-bold"
                  style={{ background: 'var(--accent-dim)', color: 'var(--accent)' }}
                >
                  {session.user?.name?.[0]?.toUpperCase() || '?'}
                </div>
              )}
            </div>
          </Link>
        </div>
      </header>

      {/* ── Main content ── */}
      <main
        ref={containerRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
        style={{
          paddingBottom: bottomControlReserve,
          scrollPaddingBottom: bottomControlReserve,
        }}
      >
        <PullIndicator distance={pullDistance} threshold={threshold} refreshing={refreshing} />
        {children}
      </main>

      {/* ── Bottom navigation ── */}
      <nav
        className="relative shrink-0 z-40 px-2"
        style={{
          bottom: 0,
          paddingBottom: 'max(8px, env(safe-area-inset-bottom, 0px))',
          background: 'var(--surface-chrome)',
          borderTop: '1px solid var(--border)',
        }}
        aria-label="Navigasi utama"
      >
        <div
          className="mx-auto flex items-center justify-around gap-1 px-1 py-1.5"
          style={{
            maxWidth: 430,
            minHeight: 66,
          }}
        >
          {NAV_TABS.map(({ href, icon: Icon, label }) => {
            const active =
              href === '/'
                ? pathname === '/'
                : pathname.startsWith(href)
            return (
              <Link
                key={href}
                href={href}
                onClick={() => {
                  // When tapping the already-active Akun tab, reset detail view
                  if (href === '/akun' && active) {
                    window.dispatchEvent(new Event('akun:reset'))
                  }
                }}
                className="relative flex-1 min-w-0"
                aria-current={active ? 'page' : undefined}
              >
                <motion.div
                  whileHover={{ y: -1 }}
                  whileTap={{ scale: 0.94 }}
                  className="relative h-[52px] rounded-2xl flex flex-col items-center justify-center gap-0.5 overflow-hidden"
                  style={{ color: active ? 'var(--accent)' : 'var(--text-muted)' }}
                >
                  {active && (
                    <motion.div
                      layoutId="nav-pill"
                      className="absolute inset-0 rounded-2xl"
                      style={{
                        background: 'linear-gradient(180deg, rgba(34,197,94,0.13), rgba(34,197,94,0.07))',
                        boxShadow: '0 8px 18px rgba(34,197,94,0.12)',
                      }}
                      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                    />
                  )}
                  <div
                    className="relative z-10 h-7 w-7 rounded-xl flex items-center justify-center"
                    style={{
                      background: active ? 'rgba(34,197,94,0.10)' : 'transparent',
                      color: active ? 'var(--accent)' : 'currentColor',
                    }}
                  >
                    <Icon size={20} strokeWidth={active ? 2.25 : 1.9} />
                  </div>
                  <span className="text-[10.5px] font-semibold leading-none relative z-10 whitespace-nowrap px-0.5">
                    {label}
                  </span>
                </motion.div>
              </Link>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <RefreshProvider>
      <DashboardShell>{children}</DashboardShell>
    </RefreshProvider>
  )
}
