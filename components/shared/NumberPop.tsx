'use client'

import { useEffect, useRef, useState } from 'react'

/**
 * Number pop-in — the digits resolve through a blur + slide cross-fade each
 * time the value changes (transitions.dev "number pop-in" pattern).
 * Animation is CSS-only (transform/opacity/filter), so it composites on the
 * GPU and stays smooth on mid-range Android. Tabular numerals keep the width
 * stable while counting up.
 */
export function NumberPop({ value, className = '' }: { value: string; className?: string }) {
  const [display, setDisplay] = useState(value)
  const [animKey, setAnimKey] = useState(0)
  const first = useRef(true)

  useEffect(() => {
    if (first.current) { first.current = false; setDisplay(value); return }
    if (value === display) return
    setDisplay(value)
    setAnimKey((k) => k + 1)
  }, [value, display])

  return (
    <span key={animKey} className={`number-pop ${animKey > 0 ? 'number-pop-enter' : ''} ${className}`}>
      {display}
    </span>
  )
}
