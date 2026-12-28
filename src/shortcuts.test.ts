// shortcuts — pure keyboard mapping (Phase 11 / #12).
//
// Tests behavior through the module's only public function `matchShortcut`.
// No mocks: the module is pure. The keyboard event is modeled as a plain
// shape { key, ctrlKey, altKey, shiftKey, metaKey } plus the focused element
// type, so tests don't need a live DOM.
//
// Assumptions encoded (stated before the first RED):
//  - Input: a keyboard event shape + the active element tag name (or null
//    when no element / focus is on <body>).
//  - Output: one of the Command literals, or null when the combo matches no
//    shortcut, lacks the Ctrl+Shift modifier pair, or focus is in a text
//    field (<input>/<textarea> — typing a workspace name must not fire
//    shortcuts).
//  - Boundary: Ctrl+Shift is REQUIRED on every letter shortcut, so plain
//    Ctrl+letter combos (claimed by the shell: Ctrl+C/D/Z/L/...) are left
//    untouched and reach the terminal (AC3 — no conflict).
//  - NOT tested here: the window keydown listener / capture-phase wiring
//    (that lives in WorkspaceShell and is verified manually).

import { describe, it, expect } from 'vitest'
import { matchShortcut, activeTagOf, type ShortcutEvent } from './shortcuts'

// Helper: build an event with only the bits that matter, defaulting to a
// non-text focused element (the terminal surface / body).
function ev(
  key: string,
  overrides: Partial<ShortcutEvent> = {},
): ShortcutEvent {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    activeTag: 'BODY',
    ...overrides,
  }
}

describe('matchShortcut', () => {
  it('maps Ctrl+Shift+N to new-workspace', () => {
    expect(matchShortcut(ev('n', { ctrlKey: true, shiftKey: true }))).toBe(
      'new-workspace',
    )
  })

  it('maps the split / close shortcuts', () => {
    const cs = { ctrlKey: true, shiftKey: true }
    expect(matchShortcut(ev('h', cs))).toBe('split-horizontal')
    // HITL 2026-09-10: split-vertical moved V → E — Ctrl+Shift+V is the
    // universal paste chord (Windows Terminal / GNOME) and pressing it used
    // to split the pane instead. V itself must now match nothing here so it
    // can fall through to the terminal's paste handler.
    expect(matchShortcut(ev('e', cs))).toBe('split-vertical')
    expect(matchShortcut(ev('v', cs))).toBe(null)
    expect(matchShortcut(ev('w', cs))).toBe('close-panel')
  })

  // --- Pane zoom (#40 / story 48): Ctrl+Shift+Z expands the focused panel --
  // The letter Z was free in the table; plain Ctrl+Z stays with the shell.

  it('maps Ctrl+Shift+Z to toggle-zoom', () => {
    expect(matchShortcut(ev('z', { ctrlKey: true, shiftKey: true }))).toBe(
      'toggle-zoom',
    )
  })

  // #40 HITL follow-up: WebKit on macOS maps Ctrl+Shift+letter combos to
  // text-input characters (e.g. ⌃⇧F reports key 'ƒ'), so the letter is also
  // matched by the PHYSICAL key (`code`, e.g. 'KeyZ') — layout- and
  // modifier-independent, the way VS Code does it.
  it('matches the physical key when macOS reports an exotic key', () => {
    const cs = { ctrlKey: true, shiftKey: true }
    expect(matchShortcut(ev('ƒ', { ...cs, code: 'KeyZ' }))).toBe('toggle-zoom')
    expect(matchShortcut(ev('≈', { ...cs, code: 'KeyN' }))).toBe('new-workspace')
  })

  it('an exotic key without a code still matches nothing', () => {
    // The code fallback is a second chance, not a bypass: no modifiers, no
    // match — and an exotic key alone never matches either.
    expect(matchShortcut(ev('ƒ', { ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(matchShortcut(ev('z', { code: 'KeyZ' }))).toBeNull()
    expect(
      matchShortcut(ev('z', { ctrlKey: true, shiftKey: true, code: 'KeyX' })),
    ).toBe('toggle-zoom') // the real `key` wins over a mismatched code
  })

  it('leaves plain Ctrl+Z (shell suspend) untouched', () => {
    // Both modifiers are required (AC2): without Shift the combo belongs to
    // the terminal — Ctrl+Z suspends the foreground job.
    expect(matchShortcut(ev('z', { ctrlKey: true }))).toBeNull()
    expect(matchShortcut(ev('Z', { ctrlKey: true }))).toBeNull()
  })

  it('does not claim Ctrl+Shift+Z with Alt or Meta held', () => {
    expect(
      matchShortcut(ev('z', { ctrlKey: true, shiftKey: true, altKey: true })),
    ).toBeNull()
    expect(
      matchShortcut(ev('z', { ctrlKey: true, shiftKey: true, metaKey: true })),
    ).toBeNull()
  })

  it('maps Ctrl+Shift+arrows to next/prev workspace', () => {
    const cs = { ctrlKey: true, shiftKey: true }
    expect(matchShortcut(ev('ArrowRight', cs))).toBe('next-workspace')
    expect(matchShortcut(ev('ArrowLeft', cs))).toBe('prev-workspace')
  })

  it('returns null without Ctrl+Shift so shell shortcuts reach the terminal', () => {
    // Plain Ctrl+C / Ctrl+D etc. must fall through (AC3 — no conflict).
    expect(matchShortcut(ev('c', { ctrlKey: true }))).toBeNull()
    expect(matchShortcut(ev('n', { shiftKey: true }))).toBeNull()
    expect(matchShortcut(ev('n', {}))).toBeNull()
  })

  it('returns null when Alt or Meta is held', () => {
    expect(
      matchShortcut(ev('n', { ctrlKey: true, shiftKey: true, altKey: true })),
    ).toBeNull()
    expect(
      matchShortcut(ev('n', { ctrlKey: true, shiftKey: true, metaKey: true })),
    ).toBeNull()
  })

  it('returns null while editing text (input / textarea)', () => {
    const cs = { ctrlKey: true, shiftKey: true, activeTag: 'INPUT' }
    expect(matchShortcut(ev('n', cs))).toBeNull()
    expect(matchShortcut(ev('w', { ...cs, activeTag: 'TEXTAREA' }))).toBeNull()
  })

  it('returns null for an unrecognized Ctrl+Shift key', () => {
    expect(matchShortcut(ev('x', { ctrlKey: true, shiftKey: true }))).toBeNull()
  })

  // --- Jump-to-unread (#57, v2.0.0 — plan decision 7): Ctrl+Shift+U --------

  it('maps Ctrl+Shift+U to jump-to-unread', () => {
    expect(matchShortcut(ev('u', { ctrlKey: true, shiftKey: true }))).toBe(
      'jump-to-unread',
    )
    // Caps lock / a shifted U must not change the answer.
    expect(matchShortcut(ev('U', { ctrlKey: true, shiftKey: true }))).toBe(
      'jump-to-unread',
    )
  })

  it('matches jump-to-unread by the physical key on the macOS code fallback', () => {
    // WebKit on macOS reports ⌃⇧U as an exotic text-input character; the
    // code decides.
    expect(
      matchShortcut(ev('§', { ctrlKey: true, shiftKey: true, code: 'KeyU' })),
    ).toBe('jump-to-unread')
  })

  it('keeps jump-to-unread out of text fields and modifier combos', () => {
    expect(
      matchShortcut(ev('u', { ctrlKey: true, shiftKey: true, activeTag: 'INPUT' })),
    ).toBeNull()
    expect(
      matchShortcut(ev('u', { ctrlKey: true, shiftKey: true, altKey: true })),
    ).toBeNull()
    expect(matchShortcut(ev('u', {}))).toBeNull()
  })

  // --- Settings shortcut (#39 follow-up): Cmd+, opens Settings (macOS) -----

  it('maps Cmd+, (Meta+Comma) to open-settings', () => {
    expect(matchShortcut(ev(',', { metaKey: true }))).toBe('open-settings')
  })

  it('does not claim Ctrl+, / plain comma / other Cmd combos', () => {
    // Ctrl+, stays free for the terminal; a bare comma is typing.
    expect(matchShortcut(ev(',', { ctrlKey: true }))).toBeNull()
    expect(matchShortcut(ev(','))).toBeNull()
    // Meta with anything else keeps falling through.
    expect(matchShortcut(ev('n', { metaKey: true }))).toBeNull()
  })

  it('returns null for Cmd+, while editing text', () => {
    expect(matchShortcut(ev(',', { metaKey: true, activeTag: 'INPUT' }))).toBeNull()
  })
})

// #40 HITL follow-up: after clicking INTO a terminal, focus sits in xterm's
// hidden helper textarea — a TEXTAREA in tag name only. Treating it like a
// text field silenced every shortcut; it IS the terminal, so shortcuts must
// stay live there.
describe('activeTagOf', () => {
  it("treats xterm's helper textarea as the terminal (no suppression)", () => {
    const ta = document.createElement('textarea')
    ta.className = 'xterm-helper-textarea'
    expect(activeTagOf(ta)).toBeNull()
  })

  it('still suppresses real text fields and passes everything else through', () => {
    expect(activeTagOf(document.createElement('input'))).toBe('INPUT')
    expect(activeTagOf(document.createElement('textarea'))).toBe('TEXTAREA')
    expect(activeTagOf(document.createElement('div'))).toBe('DIV')
    expect(activeTagOf(null)).toBeNull()
  })
})

// --- v2.2.0 (#173/#174): the registry table + the bindings-aware matcher -----
//
// Since #173 the chord table LIVES in the registry; #174 made matchShortcut
// read an EFFECTIVE table (settings overrides merged over the registry
// defaults). Contracts pinned here:
//  - DEFAULT EQUIVALENCE: with no overrides ({}), the matcher answers
//    byte-identically to pre-2.2.0 — the existing suite above already pins
//    every default case without the argument; the explicit-{} pass below
//    proves the argument path IS the default path.
//  - OVERRIDES: a rebound chord matches, the OLD chord falls through, every
//    other action keeps its chord; junk overrides (unknown ids, malformed
//    chords) change nothing.
//  - THE macOS ALIAS (plan decision 3): Cmd+Shift+P ALSO opens the palette
//    while its effective binding is still the default Ctrl+Shift+P — on
//    macOS ONLY, only for P, only while the default stands.

describe('matchShortcut with overrides (bindings-aware, #174)', () => {
  const cs = { ctrlKey: true, shiftKey: true }

  it('an explicit empty override map IS the default behavior', () => {
    // Every default chord fires identically with {} — the equivalence pass
    // over the full table.
    const cases: Array<[string, string | null]> = [
      ['n', 'new-workspace'],
      ['t', 'new-tab'],
      ['h', 'split-horizontal'],
      ['e', 'split-vertical'],
      ['w', 'close-panel'],
      ['z', 'toggle-zoom'],
      ['u', 'jump-to-unread'],
      ['ArrowRight', 'next-workspace'],
      ['ArrowLeft', 'prev-workspace'],
      ['x', null], // unclaimed letter still falls through
      ['v', null], // V stays free (the paste chord)
    ]
    for (const [key, expected] of cases) {
      expect(matchShortcut(ev(key, cs), {})).toBe(expected)
    }
    expect(matchShortcut(ev(',', { metaKey: true }), {})).toBe('open-settings')
    // ...and the suppression rules hold identically.
    expect(matchShortcut(ev('n', { ...cs, activeTag: 'INPUT' }), {})).toBeNull()
    expect(matchShortcut(ev('n', { ...cs, altKey: true }), {})).toBeNull()
  })

  it('a rebound chord matches; the OLD chord falls through to the terminal', () => {
    const overrides = { 'split-vertical': 'Ctrl+Shift+Q' }
    expect(matchShortcut(ev('q', cs), overrides)).toBe('split-vertical')
    expect(matchShortcut(ev('e', cs), overrides)).toBeNull()
    // Q's previous tenant: nothing — Q was free before.
    expect(matchShortcut(ev('q', cs), {})).toBeNull()
  })

  it("rebinding one action leaves every other action's chord intact", () => {
    const overrides = { 'new-workspace': 'Ctrl+Shift+D' }
    expect(matchShortcut(ev('d', cs), overrides)).toBe('new-workspace')
    expect(matchShortcut(ev('n', cs), overrides)).toBeNull()
    expect(matchShortcut(ev('t', cs), overrides)).toBe('new-tab')
    expect(matchShortcut(ev('ArrowRight', cs), overrides)).toBe('next-workspace')
  })

  it('an arrow override rebinds the arrow table', () => {
    const overrides = { 'next-workspace': 'Ctrl+Shift+ArrowDown' }
    expect(matchShortcut(ev('ArrowDown', cs), overrides)).toBe('next-workspace')
    expect(matchShortcut(ev('ArrowRight', cs), overrides)).toBeNull()
    expect(matchShortcut(ev('ArrowLeft', cs), overrides)).toBe('prev-workspace')
  })

  it('the settings slot rebinds like any other', () => {
    // Meta+, stays where it is by default…
    expect(matchShortcut(ev(',', { metaKey: true }), { 'open-settings': 'Meta+,' })).toBe(
      'open-settings',
    )
    // …and the ONLY grammar shape that slot holds is Meta-only comma: the
    // matcher's own modifier gate rejects anything else before the table does.
    expect(matchShortcut(ev('a', { metaKey: true, ctrlKey: true, shiftKey: true }))).toBeNull()
  })

  it('junk overrides (unknown ids, malformed chords) change nothing', () => {
    const junk = {
      'not-an-action': 'Ctrl+Shift+D',
      'close-panel': 'Ctrl+W', // malformed — dropped
      'toggle-zoom': 5 as unknown as string, // non-string — dropped
    }
    expect(matchShortcut(ev('d', cs), junk)).toBeNull()
    expect(matchShortcut(ev('w', cs), junk)).toBe('close-panel') // still default
    expect(matchShortcut(ev('z', cs), junk)).toBe('toggle-zoom')
  })

  it('the AC3 modifier gate is unchanged under overrides', () => {
    const overrides = { 'split-vertical': 'Ctrl+Shift+Q' }
    // Plain Ctrl+Q stays the terminal's, overridden action or not.
    expect(matchShortcut(ev('q', { ctrlKey: true }), overrides)).toBeNull()
    expect(matchShortcut(ev('q', { ...cs, altKey: true }), overrides)).toBeNull()
    expect(matchShortcut(ev('q', { ...cs, activeTag: 'INPUT' }), overrides)).toBeNull()
  })
})

describe('matchShortcut: the macOS Cmd+Shift+P alias (decision 3)', () => {
  // The alias reads navigator.platform through isMacosPlatform(); jsdom
  // reports no platform, so each test pins the platform it needs (the
  // SettingsDialog suite's stub pattern), restoring it after.
  const withPlatform = (value: string, fn: () => void) => {
    Object.defineProperty(window.navigator, 'platform', { value, configurable: true })
    try {
      fn()
    } finally {
      delete (window.navigator as { platform?: string }).platform
    }
  }

  const cmdShiftP = {
    key: 'p',
    ctrlKey: false,
    shiftKey: true,
    altKey: false,
    metaKey: true,
    activeTag: 'BODY',
  }

  it('on macOS Cmd+Shift+P ALSO opens the palette while the default stands', () => {
    withPlatform('MacIntel', () => {
      expect(matchShortcut(cmdShiftP)).toBe('open-command-palette')
      // …with the default explicitly re-saved — the EFFECTIVE chord is what
      // gates the alias, not the absence of an override.
      expect(
        matchShortcut(cmdShiftP, { 'open-command-palette': 'Ctrl+Shift+P' }),
      ).toBe('open-command-palette')
    })
  })

  it('the alias dies once the palette is rebound away from Ctrl+Shift+P', () => {
    withPlatform('MacIntel', () => {
      expect(
        matchShortcut(cmdShiftP, { 'open-command-palette': 'Ctrl+Shift+Q' }),
      ).toBeNull()
    })
  })

  it('the alias is macOS-ONLY — elsewhere Cmd+Shift+P falls through', () => {
    withPlatform('Win32', () => {
      expect(matchShortcut(cmdShiftP)).toBeNull()
    })
    withPlatform('Linux x86_64', () => {
      expect(matchShortcut(cmdShiftP)).toBeNull()
    })
  })

  it('the alias is P-ONLY and refuses foreign modifiers', () => {
    withPlatform('MacIntel', () => {
      // Other letters keep falling through under Cmd+Shift.
      expect(matchShortcut(ev('n', { shiftKey: true, metaKey: true }))).toBeNull()
      expect(matchShortcut(ev('p', { shiftKey: true, metaKey: true, ctrlKey: true }))).toBeNull()
      expect(matchShortcut(ev('p', { shiftKey: true, metaKey: true, altKey: true }))).toBeNull()
      // Text fields suppress it like every other shortcut.
      expect(matchShortcut({ ...cmdShiftP, activeTag: 'INPUT' })).toBeNull()
    })
  })
})
