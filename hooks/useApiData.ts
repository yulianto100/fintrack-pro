'use client'

import { useState, useEffect, useCallback, useRef } from 'react'

async function apiFetch<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${url}`)
  const json = await res.json()
  return json.data as T
}

export function useApiData<T>(
  url: string | null,
  opts: { refreshMs?: number; defaultValue?: T; refreshEvents?: string[] } = {}
) {
  const { refreshMs = 0, defaultValue = null, refreshEvents } = opts
  const [data, setData] = useState<T | null>(defaultValue as T | null)
  const [loading, setLoading] = useState(!!url)
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<NodeJS.Timeout>()
  const mountedRef = useRef(true)
  const requestSequence = useRef(0)
  // Keep a stable ref to the latest url so refetch() always uses current url
  const urlRef = useRef(url)
  urlRef.current = url

  const fetch_ = useCallback(async () => {
    const currentUrl = urlRef.current
    const sequence = ++requestSequence.current
    if (!currentUrl) return
    const current = () => mountedRef.current && sequence === requestSequence.current && currentUrl === urlRef.current
    try {
      const result = await apiFetch<T>(currentUrl)
      if (current()) { setData(result); setError(null) }
    } catch (err) {
      if (current()) setError(String(err))
    } finally {
      if (current()) setLoading(false)
    }
  }, []) // stable — never recreated

  useEffect(() => {
    mountedRef.current = true

    if (!url) {
      setLoading(false)
      return () => { mountedRef.current = false }
    }

    setLoading(true)
    fetch_()

    if (refreshMs > 0) {
      timer.current = setInterval(fetch_, refreshMs)
    }

    return () => {
      mountedRef.current = false
      requestSequence.current++
      clearInterval(timer.current)
    }
  }, [url, refreshMs]) // fetch_ intentionally omitted — it's stable

  const refetch = useCallback(() => { fetch_() }, [fetch_])

  // Cross-component invalidation: other pages/hooks dispatch these events
  // after mutations, so a mounted list refreshes instead of going stale.
  const eventsKey = refreshEvents?.join('|') ?? ''
  useEffect(() => {
    if (!eventsKey) return
    const handler = () => { fetch_() }
    const events = eventsKey.split('|')
    events.forEach((e) => window.addEventListener(e, handler))
    return () => events.forEach((e) => window.removeEventListener(e, handler))
  }, [eventsKey, fetch_])

  return { data, loading, error, refetch }
}

// List variant — always returns an array, never null
export function useApiList<T>(
  url: string | null,
  opts: { refreshMs?: number; refreshEvents?: string[] } = {}
) {
  const result = useApiData<T[]>(url, { ...opts, defaultValue: [] })
  return { ...result, data: result.data ?? [] }
}
