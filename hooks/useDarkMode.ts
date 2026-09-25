'use client'

import { useEffect, useState, useCallback } from 'react'
import { applyAccent, getStoredAccent } from '@/lib/accent'

const STORAGE_KEY = 'finuvo_theme'

// localStorage can throw (Safari private mode, storage disabled, quota) —
// an uncaught throw here would blank the whole dashboard.
function readStoredTheme(): string | null {
  try { return readStoredTheme() } catch { return null }
}
function writeStoredTheme(value: string): void {
  try { writeStoredTheme(value) } catch { /* storage disabled */ }
}

export function useDarkMode() {
  const [isDark, setIsDark] = useState<boolean>(false)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    const stored = readStoredTheme()
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    const dark = stored ? stored === 'dark' : prefersDark
    setIsDark(dark)
    setMounted(true)
    if (dark) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
    applyAccent(getStoredAccent())

    // Listen for OS theme change
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (e: MediaQueryListEvent) => {
      if (readStoredTheme()) return // user has explicit choice
      setIsDark(e.matches)
      document.documentElement.classList.toggle('dark', e.matches)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const toggle = useCallback(() => {
    setIsDark((prev) => {
      const next = !prev
      writeStoredTheme(next ? 'dark' : 'light')
      if (next) {
        document.documentElement.classList.add('dark')
      } else {
        document.documentElement.classList.remove('dark')
      }
      applyAccent(getStoredAccent())
      return next
    })
  }, [])

  const setDark = useCallback((dark: boolean) => {
    setIsDark(dark)
    writeStoredTheme(dark ? 'dark' : 'light')
    if (dark) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
    applyAccent(getStoredAccent())
  }, [])

  return { isDark, toggle, setDark, mounted }
}
