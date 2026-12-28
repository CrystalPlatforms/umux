// popPresence — mount-through-exit for the hand-rolled popups (v2.1.0 UX
// polish).
//
// Every dropdown, menu and modal in this app renders conditionally
// (`open && ...`), so a CSS exit animation would never play: the element
// unmounts the moment the state flips. This hook keeps it mounted for the
// few milliseconds the `.is-closing` class animates, then releases it —
// the in/out pair the PO asked for (fade + a slight scale/slide, the
// spring token's family). Under prefers-reduced-motion the CSS drops the
// movement entirely; the timed release stays (the element simply
// disappears, unanimated).

import { useEffect, useRef, useState } from 'react'

/** Matches the CSS exit animations (0.15s) plus one frame of headroom. */
export const POP_EXIT_MS = 170

export function usePopPresence(
  open: boolean,
): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open)
  const [closing, setClosing] = useState(false)
  const timerRef = useRef<number | null>(null)

  useEffect(() => {
    if (open) {
      // A re-open during the exit cancels the release — the same element
      // flips back to its enter state instead of vanishing under it.
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      setMounted(true)
      setClosing(false)
      return
    }
    if (!mounted) return
    setClosing(true)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      setMounted(false)
      setClosing(false)
    }, POP_EXIT_MS)
    return () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [open, mounted])

  return { mounted, closing }
}

// The value-flavored twin: popups whose CONTENT reads from the very value
// that closes them (the context menu, the confirm dialogs, the ports
// tooltip) must keep rendering their last meaningful value while the exit
// animation plays — the state is already null, the screen is not. `shown`
// freezes that last value through the hold; render against `shown` instead
// of the raw value.
export function usePopShown<T>(
  value: T,
  isEmpty: (v: T) => boolean,
): { shown: T; mounted: boolean; closing: boolean } {
  const open = !isEmpty(value)
  const pop = usePopPresence(open)
  const lastRef = useRef<T>(value)
  useEffect(() => {
    if (!isEmpty(value)) lastRef.current = value
  })
  const shown = pop.mounted ? (open ? value : lastRef.current) : value
  return { shown, mounted: pop.mounted, closing: pop.closing }
}
