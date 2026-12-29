// actionRegistry — unit suite (v2.2.0, #173).
//
// The registry is the SINGLE catalog of every app action plus the chord
// model both rebind surfaces (palette display, editor capture, matcher,
// CLI/store twin) share. Behavior pinned here, at the contract level:
//
//  - THE CATALOG: 11 actions (the plan's "12" counted open-settings twice),
//    every ActionId listed EXACTLY ONCE, grouped Workspace → Panels →
//    Navigation → App, every entry descriptive only (no handler pointers —
//    decision 1's split).
//  - THE DEFAULT TABLE: one binding per action, the pre-2.2.0 chords
//    verbatim (N/T/H/E/W/Z/U, both arrows, Meta+,) plus Ctrl+Shift+P for
//    the palette; V stays free (the paste-chord HITL rule).
//  - THE CHORD GRAMMAR (decision 3): exactly three rebindable families
//    (Ctrl+Shift+<letter uppercase>, Ctrl+Shift+<digit>,
//    Ctrl+Shift+<ArrowKey>) plus the Meta+, settings slot — exact-case,
//    so plain Ctrl+letter, bare keys and Alt/Meta+letter are refused (the
//    AC3 rule: rebinding changes the KEY, never the modifier family).
//  - parse/format round-trip byte-identically for every valid chord;
//    display normalization is mac-ONLY (⌃⇧⌘ glyphs), elsewhere identity.
//  - effectiveBindings: overrides merge OVER defaults; unknown ids and
//    junk chords drop (the LOAD coercion's second line of defense).
//  - findBindingConflict: names the exact OTHER action whose EFFECTIVE
//    binding equals the chord, never the edited one (decision 5).
//  - THE PARITY LIST: SHORTCUT_ACTIONS mirrors the Rust store's
//    SHORTCUT_ACTIONS 1:1 in the same order (the shared contract comment
//    pins both sides; drift fails THIS suite and the Rust twin).

import { describe, expect, it } from 'vitest'
import {
  ALL_ACTION_IDS,
  BINDINGS_COVER_EVERY_ACTION,
  DEFAULT_BINDINGS,
  MENU_ACTIONS,
  MENU_REGISTRY_COVERS_EVERY_ACTION,
  REGISTRY,
  REGISTRY_COVERS_EVERY_ACTION,
  SHORTCUT_ACTIONS,
  chordFromKeyEvent,
  effectiveBindings,
  findBindingConflict,
  formatChord,
  formatChordDisplay,
  isValidChord,
  parseChord,
  shortcutActionKey,
  type ActionDef,
  type MenuActionDef,
} from './actionRegistry'

// The ids in REGISTRY order — the display order the palette and the editor
// render (Workspace → Panels → Navigation → App).
const REGISTRY_IDS = REGISTRY.map((e) => e.id)

// The store order (SHORTCUT_ACTIONS) — what the CLI help and the Rust
// parity list print.
const STORE_IDS = [
  'new-workspace',
  'new-tab',
  'next-workspace',
  'prev-workspace',
  'split-horizontal',
  'split-vertical',
  'close-panel',
  'toggle-zoom',
  'jump-to-unread',
  'open-command-palette',
  'open-settings',
] as const

describe('the registry catalog', () => {
  it('lists exactly the 11 app actions, every id ONCE', () => {
    expect(REGISTRY).toHaveLength(11)
    expect(new Set(REGISTRY_IDS).size).toBe(REGISTRY.length)
    expect([...REGISTRY_IDS].sort()).toEqual([...STORE_IDS].sort())
  })

  it('shortcuts for every action — including the palette itself', () => {
    for (const id of STORE_IDS) expect(REGISTRY_IDS).toContain(id)
    expect(REGISTRY_IDS).toContain('open-command-palette')
  })

  it('groups rows Workspace → Panels → Navigation → App in order', () => {
    const groups = REGISTRY.map((e) => e.group)
    expect([...new Set(groups)]).toEqual(['Workspace', 'Panels', 'Navigation', 'App'])
  })

  it('every entry is descriptive only — no handler pointers (decision 1)', () => {
    for (const entry of REGISTRY as ReadonlyArray<ActionDef>) {
      expect(Object.keys(entry).sort()).toEqual(['group', 'icon', 'id', 'keywords', 'label'])
      expect(typeof entry.id).toBe('string')
      expect(typeof entry.label).toBe('string')
      expect(entry.keywords.length).toBeGreaterThan(0)
      expect(entry.keywords.every((k) => k === k.toLowerCase())).toBe(true)
    }
  })

  it('the compile-time coverage guards hold', () => {
    expect(REGISTRY_COVERS_EVERY_ACTION).toBe(true)
    expect(Object.keys(BINDINGS_COVER_EVERY_ACTION).sort()).toEqual([...STORE_IDS].sort())
  })
})

describe('DEFAULT_BINDINGS', () => {
  it('carries the pre-2.2.0 table verbatim plus the palette chord', () => {
    expect(DEFAULT_BINDINGS).toEqual({
      'new-workspace': 'Ctrl+Shift+N',
      'new-tab': 'Ctrl+Shift+T',
      'next-workspace': 'Ctrl+Shift+ArrowRight',
      'prev-workspace': 'Ctrl+Shift+ArrowLeft',
      'split-horizontal': 'Ctrl+Shift+H',
      'split-vertical': 'Ctrl+Shift+E',
      'close-panel': 'Ctrl+Shift+W',
      'toggle-zoom': 'Ctrl+Shift+Z',
      'jump-to-unread': 'Ctrl+Shift+U',
      'open-command-palette': 'Ctrl+Shift+P',
      'open-settings': 'Meta+,',
    })
  })

  it('every default chord passes the shared grammar', () => {
    for (const chord of Object.values(DEFAULT_BINDINGS)) {
      expect(isValidChord(chord), chord).toBe(true)
    }
  })

  it('keeps V free (the universal paste chord — HITL 2026-09-10)', () => {
    expect(Object.values(DEFAULT_BINDINGS)).not.toContain('Ctrl+Shift+V')
  })

  it('SHORTCUT_ACTIONS mirrors the Rust store list 1:1, in store order', () => {
    expect(SHORTCUT_ACTIONS).toEqual(STORE_IDS)
  })

  it('shortcutActionKey is the CLI/kebab key of one action', () => {
    expect(shortcutActionKey('split-vertical')).toBe('shortcut-split-vertical')
    expect(shortcutActionKey('open-command-palette')).toBe('shortcut-open-command-palette')
    for (const id of SHORTCUT_ACTIONS) expect(shortcutActionKey(id)).toMatch(/^shortcut-/)
  })
})

describe('the chord grammar (isValidChord / parseChord)', () => {
  it('accepts the three Ctrl+Shift families and the Meta+, slot', () => {
    for (const chord of [
      'Ctrl+Shift+A', // canonical uppercase letter
      'Ctrl+Shift+Z',
      'Ctrl+Shift+5', // digit
      'Ctrl+Shift+0',
      'Ctrl+Shift+ArrowUp',
      'Ctrl+Shift+ArrowDown',
      'Ctrl+Shift+ArrowLeft',
      'Ctrl+Shift+ArrowRight',
      'Meta+,', // the open-settings macOS slot
    ]) {
      expect(isValidChord(chord), chord).toBe(true)
      expect(parseChord(chord)).not.toBeNull()
    }
  })

  it('refuses plain Ctrl+letter, bare keys and Alt/Meta chords (the AC3 families)', () => {
    for (const junk of [
      'Ctrl+N', // plain Ctrl+letter — the shell's keys
      'Ctrl+Q',
      'Q', // bare key
      'Shift+Q',
      'Alt+Shift+Q',
      'Meta+Q',
      'Ctrl+,', // the comma slot is Meta-only
      'Ctrl+Shift+q', // exact-case: a lowercase letter is junk
      'ctrl+shift+q',
      'CTRL+SHIFT+Q',
      'Ctrl+shift+Q',
      'Ctrl+Shift+Arrowup', // arrow names are exact
      'Ctrl+Shift+arrowRight',
      'Ctrl+Shift+AB', // two letters
      'Ctrl+Shift+F1', // not a letter/digit/arrow
      'Ctrl+Shift+', // empty key
      'Ctrl+Shift', // two parts only
      'Meta+;', // the settings slot is the comma, nothing else
      'Meta+Ctrl+,',
      '',
      'default',
    ]) {
      expect(isValidChord(junk), junk).toBe(false)
      expect(parseChord(junk), junk).toBeNull()
    }
  })

  it('parses into the modifier/key shape the matcher and capture consume', () => {
    expect(parseChord('Ctrl+Shift+Q')).toEqual({ ctrl: true, shift: true, meta: false, key: 'Q' })
    expect(parseChord('Ctrl+Shift+7')).toEqual({ ctrl: true, shift: true, meta: false, key: '7' })
    expect(parseChord('Ctrl+Shift+ArrowLeft')).toEqual({
      ctrl: true,
      shift: true,
      meta: false,
      key: 'ArrowLeft',
    })
    expect(parseChord('Meta+,')).toEqual({ ctrl: false, shift: false, meta: true, key: ',' })
  })

  it('formatChord round-trips every valid chord byte-identically', () => {
    for (const chord of [
      'Ctrl+Shift+A',
      'Ctrl+Shift+5',
      'Ctrl+Shift+ArrowUp',
      'Ctrl+Shift+ArrowRight',
      'Meta+,',
    ]) {
      expect(formatChord(parseChord(chord)!)).toBe(chord)
    }
  })
})

describe('formatChordDisplay (display normalization is mac-ONLY)', () => {
  it('outside macOS the canonical storage string stands', () => {
    expect(formatChordDisplay('Ctrl+Shift+P', false)).toBe('Ctrl+Shift+P')
    expect(formatChordDisplay('Meta+,', false)).toBe('Meta+,')
    expect(formatChordDisplay('Ctrl+Shift+ArrowRight', false)).toBe('Ctrl+Shift+ArrowRight')
  })

  it('on macOS the menu-bar glyph reading replaces the words', () => {
    expect(formatChordDisplay('Ctrl+Shift+P', true)).toBe('⌃⇧P')
    expect(formatChordDisplay('Meta+,', true)).toBe('⌘,')
    expect(formatChordDisplay('Ctrl+Shift+ArrowLeft', true)).toBe('⌃⇧ArrowLeft')
  })

  it('a junk chord renders as-is on both platforms (never crashes the UI)', () => {
    expect(formatChordDisplay('Ctrl+Shift+', true)).toBe('Ctrl+Shift+')
    expect(formatChordDisplay('Ctrl+Shift+', false)).toBe('Ctrl+Shift+')
  })
})

describe('chordFromKeyEvent (the editor capture)', () => {
  const cs = { ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }

  it('mints canonical chords for the three families', () => {
    expect(chordFromKeyEvent({ key: 'q', ...cs })).toBe('Ctrl+Shift+Q') // uppercased
    expect(chordFromKeyEvent({ key: 'Q', ...cs })).toBe('Ctrl+Shift+Q') // caps lock safe
    expect(chordFromKeyEvent({ key: '7', ...cs })).toBe('Ctrl+Shift+7')
    expect(chordFromKeyEvent({ key: 'ArrowDown', ...cs })).toBe('Ctrl+Shift+ArrowDown')
  })

  it('mints the Meta+, settings chord and nothing else in that slot', () => {
    expect(chordFromKeyEvent({ key: ',', ctrlKey: false, shiftKey: false, altKey: false, metaKey: true })).toBe('Meta+,')
    // Ctrl+, / Shift+, / Meta with other keys are NOT bindings.
    expect(chordFromKeyEvent({ key: ',', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false })).toBeNull()
    expect(chordFromKeyEvent({ key: ';', ctrlKey: false, shiftKey: false, altKey: false, metaKey: true })).toBeNull()
    expect(chordFromKeyEvent({ key: 'a', ctrlKey: false, shiftKey: false, altKey: false, metaKey: true })).toBeNull()
  })

  it('refuses everything outside the grammar so capture can never mint junk', () => {
    // No modifiers / partial modifiers.
    expect(chordFromKeyEvent({ key: 'q', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })).toBeNull()
    expect(chordFromKeyEvent({ key: 'q', ctrlKey: true, shiftKey: false, altKey: false, metaKey: false })).toBeNull()
    expect(chordFromKeyEvent({ key: 'q', ctrlKey: false, shiftKey: true, altKey: false, metaKey: false })).toBeNull()
    // Alt is a foreign modifier family.
    expect(chordFromKeyEvent({ key: 'q', ctrlKey: true, shiftKey: true, altKey: true, metaKey: false })).toBeNull()
    // Meta+letter.
    expect(chordFromKeyEvent({ key: 'q', ctrlKey: true, shiftKey: true, altKey: false, metaKey: true })).toBeNull()
    // Non-alphanumeric keys, function keys, modifier keys alone.
    expect(chordFromKeyEvent({ key: ';', ...cs })).toBeNull()
    expect(chordFromKeyEvent({ key: 'F2', ...cs })).toBeNull()
    expect(chordFromKeyEvent({ key: 'Escape', ...cs })).toBeNull()
    expect(chordFromKeyEvent({ key: 'Enter', ...cs })).toBeNull()
    expect(chordFromKeyEvent({ key: 'Control', ...cs })).toBeNull()
    expect(chordFromKeyEvent({ key: 'Shift', ...cs })).toBeNull()
  })
})

describe('effectiveBindings (defaults + overrides)', () => {
  it('an empty override map IS the default table', () => {
    expect(effectiveBindings({})).toEqual(DEFAULT_BINDINGS)
  })

  it('a valid override wins over its default; the others stay default', () => {
    const effective = effectiveBindings({ 'split-vertical': 'Ctrl+Shift+Q' })
    expect(effective['split-vertical']).toBe('Ctrl+Shift+Q')
    expect(effective['split-horizontal']).toBe('Ctrl+Shift+H')
    expect(effective['open-command-palette']).toBe('Ctrl+Shift+P')
  })

  it('an override for the settings slot merges like any other', () => {
    const effective = effectiveBindings({ 'open-settings': 'Meta+,' })
    expect(effective['open-settings']).toBe('Meta+,')
  })

  it('unknown ids and junk chords drop (a hand-edited file cannot inject them)', () => {
    const effective = effectiveBindings({
      'new-workspace': 'Ctrl+Shift+D', // survives
      'not-an-action': 'Ctrl+Shift+D', // unknown id — dropped
      'close-panel': 'Ctrl+Q', // malformed chord — dropped
      'toggle-zoom': 5 as unknown as string, // non-string — dropped
    })
    expect(effective['new-workspace']).toBe('Ctrl+Shift+D')
    expect(effective['close-panel']).toBe('Ctrl+Shift+W')
    expect(effective['toggle-zoom']).toBe('Ctrl+Shift+Z')
    expect(Object.keys(effective).sort()).toEqual([...STORE_IDS].sort())
  })
})

describe('findBindingConflict (the blocked save, decision 5)', () => {
  it('names the action whose DEFAULT binding equals the chord', () => {
    expect(findBindingConflict('Ctrl+Shift+N', {}, 'split-vertical')).toBe('new-workspace')
    expect(findBindingConflict('Ctrl+Shift+ArrowRight', {}, 'new-tab')).toBe('next-workspace')
    expect(findBindingConflict('Meta+,', {}, 'new-tab')).toBe('open-settings')
  })

  it('a free chord conflicts with nothing', () => {
    expect(findBindingConflict('Ctrl+Shift+Q', {}, 'split-vertical')).toBeNull()
    expect(findBindingConflict('Ctrl+Shift+9', {}, 'new-tab')).toBeNull()
  })

  it('reads the EFFECTIVE bindings — an override makes its chord taken', () => {
    // close-panel was rebound to Q; Q is now taken even though its default
    // (W) is not — and its DEFAULT chord W is free again.
    const overrides = { 'close-panel': 'Ctrl+Shift+Q' }
    expect(findBindingConflict('Ctrl+Shift+Q', overrides, 'split-vertical')).toBe('close-panel')
    expect(findBindingConflict('Ctrl+Shift+W', overrides, 'split-vertical')).toBeNull()
  })

  it('never conflicts with the action being edited itself', () => {
    // Saving split-vertical's own chord (unchanged) is not a conflict.
    expect(findBindingConflict('Ctrl+Shift+E', {}, 'split-vertical')).toBeNull()
    // The same for an overridden chord being re-saved.
    const overrides = { 'split-vertical': 'Ctrl+Shift+Q' }
    expect(findBindingConflict('Ctrl+Shift+Q', overrides, 'split-vertical')).toBeNull()
  })
})

// --- The menu-only defs (v2.3.0, #82–#84) -------------------------------------
//
// The menus are the registry's THIRD consumer. Their actions are NOT
// rebindable: they live in MENU_ACTIONS and never touch SHORTCUT_ACTIONS or
// DEFAULT_BINDINGS — the Rust store mirrors SHORTCUT_ACTIONS 1:1, so a
// menu-only id reaching that list would silently grow the backend surface
// (the parity contract fails on both sides).
describe('MENU_ACTIONS (the menu-only defs, v2.3.0)', () => {
  it('covers every MenuActionId exactly once, descriptive only', () => {
    expect(MENU_REGISTRY_COVERS_EVERY_ACTION).toBe(true)
    const ids = MENU_ACTIONS.map((e) => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const entry of MENU_ACTIONS as ReadonlyArray<MenuActionDef>) {
      expect(Object.keys(entry).sort()).toEqual(['group', 'icon', 'id', 'keywords', 'label'])
      expect(entry.keywords.length).toBeGreaterThan(0)
      expect(entry.keywords.every((k) => k === k.toLowerCase())).toBe(true)
    }
  })

  it('never enters the rebindable surface — SHORTCUT_ACTIONS stays 11, DEFAULT_BINDINGS too', () => {
    // The Rust parity contract: the store mirrors SHORTCUT_ACTIONS 1:1 —
    // a menu-only id in either list is a backend change, not a menu entry.
    expect(SHORTCUT_ACTIONS).toHaveLength(11)
    expect(Object.keys(DEFAULT_BINDINGS)).toHaveLength(11)
    const menuOnly = new Set<string>(MENU_ACTIONS.map((e) => e.id))
    for (const id of SHORTCUT_ACTIONS) expect(menuOnly.has(id), id).toBe(false)
    for (const id of Object.keys(DEFAULT_BINDINGS)) expect(menuOnly.has(id), id).toBe(false)
  })

  it('groups rows in menu-section order File → Edit → View → Help', () => {
    const groups = MENU_ACTIONS.map((e) => e.group)
    const firstSeen = [...new Set(groups)]
    expect(firstSeen).toEqual(['File', 'Edit', 'View', 'Help'])
  })

  it('ALL_ACTION_IDS is the rebindable 11 plus these, with no overlap', () => {
    expect(ALL_ACTION_IDS).toEqual([
      ...REGISTRY.map((d) => d.id),
      ...MENU_ACTIONS.map((d) => d.id),
    ])
    expect(new Set(ALL_ACTION_IDS).size).toBe(ALL_ACTION_IDS.length)
  })
})
