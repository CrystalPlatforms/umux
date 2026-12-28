// popPresence — the mount-through-exit contract (v2.1.0 UX polish round).
//
// Every dropdown, menu and modal renders conditionally, so a CSS exit
// animation would never play. The hook holds the element mounted for the
// .is-closing window, then releases it. These tests pin the small contract
// the whole popup layer builds on:
//
// Assumptions encoded:
//  - mounted mirrors `open` immediately on mount and on re-open; a close
//    keeps it true through the hold and drops it after POP_EXIT_MS.
//  - closing is true ONLY during the hold (the .is-closing driver).
//  - a re-open during the hold CANCELS the release — the same element flips
//    back to its enter state instead of vanishing under it.
//  - usePopShown freezes the last non-empty value through the hold (the
//    value-driven popups render their last meaningful content while the
//    state is already null) and hands back the raw value once released.
//  - NOT tested here: the CSS itself (app.css token rules — design-tokens
//    suite) and each popup's wiring (component suites).

import { describe, it, expect } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { POP_EXIT_MS, usePopPresence, usePopShown } from './popPresence'

describe('usePopPresence', () => {
  it('an open popup mounts immediately, not closing', () => {
    const { result } = renderHook(() => usePopPresence(true))
    expect(result.current).toEqual({ mounted: true, closing: false })
  })

  it('a closed popup never mounts', () => {
    const { result } = renderHook(() => usePopPresence(false))
    expect(result.current).toEqual({ mounted: false, closing: false })
  })

  it('a close holds the element mounted for the .is-closing window, then releases', async () => {
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => usePopPresence(open),
      { initialProps: { open: true } },
    )

    rerender({ open: false })

    // Held: still in the DOM, flagged for the exit animation.
    expect(result.current.mounted).toBe(true)
    expect(result.current.closing).toBe(true)

    await waitFor(() => expect(result.current.mounted).toBe(false))
    expect(result.current.closing).toBe(false)
  })

  it('a re-open during the hold cancels the release', async () => {
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => usePopPresence(open),
      { initialProps: { open: true } },
    )

    rerender({ open: false })
    expect(result.current.closing).toBe(true)

    rerender({ open: true })
    expect(result.current.closing).toBe(false)
    expect(result.current.mounted).toBe(true)

    // Past the exit window the popup is STILL there — the release was
    // cancelled, not delayed.
    await act(() => new Promise((resolve) => setTimeout(resolve, POP_EXIT_MS + 60)))
    expect(result.current.mounted).toBe(true)
    expect(result.current.closing).toBe(false)
  })
})

describe('usePopShown', () => {
  it('an open popup shows the raw value, mounted and not closing', () => {
    const { result } = renderHook(() =>
      usePopShown<string | null>('menu-a', (v) => v == null),
    )
    expect(result.current).toEqual({ shown: 'menu-a', mounted: true, closing: false })
  })

  it('an empty value keeps the popup unmounted', () => {
    const { result } = renderHook(() =>
      usePopShown<string | null>(null, (v) => v == null),
    )
    expect(result.current.mounted).toBe(false)
    expect(result.current.shown).toBeNull()
  })

  it('the hold freezes the LAST meaningful value while the state is already null', async () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: string | null }) =>
        usePopShown<string | null>(value, (v) => v == null),
      { initialProps: { value: 'menu-a' as string | null } },
    )

    rerender({ value: null })

    // The close already happened in state; the screen still reads menu-a.
    expect(result.current.closing).toBe(true)
    expect(result.current.shown).toBe('menu-a')

    await waitFor(() => expect(result.current.mounted).toBe(false))
    // Released: back to the raw value (the caller renders nothing anyway).
    expect(result.current.shown).toBeNull()
  })

  it('a re-open shows the new value, not the frozen one', () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: string | null }) =>
        usePopShown<string | null>(value, (v) => v == null),
      { initialProps: { value: 'menu-a' as string | null } },
    )

    rerender({ value: null })
    expect(result.current.shown).toBe('menu-a')

    rerender({ value: 'menu-b' })
    expect(result.current.shown).toBe('menu-b')
    expect(result.current.closing).toBe(false)
  })
})
