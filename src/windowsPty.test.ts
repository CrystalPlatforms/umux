// windowsPty — the ConPTY compatibility option for xterm (#143, "term bug 2").
//
// On Windows the local panel bytes come out of ConPTY, which does NOT behave
// like a Unix pty, and xterm compensates ONLY when the app declares the pty
// host via the `windowsPty` option (the option VS Code sets; umux never did).
// Without it TUIs on Windows drew crooked: ConPTY redraws landed on rows
// xterm had wrapped/shifted, overprinting the screen.
//
// Behavior under test — `windowsPtyOption(userAgent)`:
//   1. A Windows UA yields `{ backend: 'conpty', buildNumber: 19045 }` — the
//      LEGACY branch of xterm's read. The 2026-12-12 bisection: the modern
//      branch (buildNumber >= 21376 → reflow ON) still crooked on the live
//      machine, and the absence of the option crooked before it. ConPTY does
//      its own reflow internally; xterm re-wrapping ON TOP of that is the
//      double-wrap that overprints the screen. The legacy branch disables
//      xterm-side reflow, turns on the "line ends wrapped iff the last char
//      is not whitespace" assumption that matches ConPTY's stream shape, and
//      keeps the rows-increase→scrollback correction — exactly the knobs the
//      wrap-class symptom needs.
//   2. Non-Windows UAs yield `undefined` — mac/linux ptys keep the plain
//      Unix interpretation.
//
// NOT tested here (HITL): the visual fix itself.

import { describe, expect, it } from 'vitest'
import { windowsPtyOption } from './windowsPty'

// Real-world UA shapes, trimmed to the platform token.
const WIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

describe('windowsPtyOption (#143)', () => {
  it('declares ConPTY with the legacy build for any Windows host', () => {
    expect(windowsPtyOption(WIN_UA)).toEqual({
      backend: 'conpty',
      buildNumber: 19045,
    })
  })

  it('returns nothing for a macOS UA — Unix pty, no workarounds', () => {
    expect(windowsPtyOption(MAC_UA)).toBeUndefined()
  })

  it('returns nothing for a Linux UA — Unix pty, no workarounds', () => {
    expect(windowsPtyOption(LINUX_UA)).toBeUndefined()
  })
})
