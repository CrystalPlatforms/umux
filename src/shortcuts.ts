// shortcuts — pure keyboard mapping (Phase 11 / #12, story 33; v2.2.0 #173
// moves the chord TABLE to the registry).
//
// Deep, pure module: maps a keyboard event to an app action (or null). No
// I/O, no DOM listeners — those live in WorkspaceShell. The window-level
// keydown handler calls matchShortcut and, on a match, preventDefault()s and
// dispatches the command; everything else falls through to the terminal
// untouched.
//
// Since #173 the chord table ITSELF (the default bindings) lives in
// src/actionRegistry.ts — the single registry of every app action; this
// module keeps the EVENT-matching mechanics: it derives the event-shaped
// lookup (letters / arrows / the Meta+, slot) from the EFFECTIVE chord
// table it is handed (#174: `matchShortcut(event, overrides)` — the shell
// passes the settings-loaded overrides; with none the table is the
// registry defaults and the behavior is byte-identical to pre-2.2.0). The
// `Command` union is re-exported from the registry so there is one id type.
//
// Conflict avoidance (AC3): every letter shortcut requires BOTH Ctrl and
// Shift, so plain Ctrl+letter combos the shell claims (Ctrl+C/D/Z/L/W on
// some shells, ...) never match here and reach the PTY. The one exception is
// Meta+, (open-settings): the macOS preferences convention, Meta-only. Focus
// in a text field (workspace rename / create) suppresses all shortcuts so
// typing names does not trigger actions.

import {
  effectiveBindings,
  parseChord,
  type ActionId,
} from './actionRegistry'
import { isMacosPlatform } from './importWizard'

export type { Command } from './actionRegistry'

/// Shape of the keyboard event matchShortcut consumes. `activeTag` is the
/// uppercased tagName of the focused element (or 'BODY' / null when nothing
/// focusable is active) — used to suppress shortcuts while editing text (see
/// activeTagOf for how that tag is derived). `code` is the PHYSICAL key
/// (e.g. 'KeyZ'): on macOS WebKit reports Ctrl+Shift+letter as text-input
/// characters (⌃⇧F → key 'ƒ'), so the letter is matched by code as a
/// fallback — layout- and modifier-independent.
export type ShortcutEvent = {
  key: string
  code?: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
  activeTag: string | null
}

/// The event-shaped lookup derived from a chord table: lowercased letter/
/// digit `key` -> action (caps-lock / Shift state on the letter itself does
/// not matter), the Shift-state-independent arrow names in their own table,
/// and the Meta+, slot apart (it gates on modifiers, not the table flow).
function tablesFromChords(chords: Record<string, string>): {
  letters: Record<string, ActionId>
  arrows: Record<string, ActionId>
  metaComma: ActionId | null
} {
  const letters: Record<string, ActionId> = {}
  const arrows: Record<string, ActionId> = {}
  let metaComma: ActionId | null = null
  for (const [id, chord] of Object.entries(chords)) {
    const action = id as ActionId
    const parsed = parseChord(chord)
    if (parsed == null) continue
    if (parsed.meta && !parsed.ctrl && !parsed.shift && parsed.key === ',') {
      metaComma = action
      continue
    }
    if (!parsed.ctrl || !parsed.shift) continue
    if (
      parsed.key === 'ArrowUp' ||
      parsed.key === 'ArrowDown' ||
      parsed.key === 'ArrowLeft' ||
      parsed.key === 'ArrowRight'
    ) {
      arrows[parsed.key] = action
    } else {
      letters[parsed.key.toLowerCase()] = action
    }
  }
  return { letters, arrows, metaComma }
}

// The default tables derive from the registry (one source of truth — the
// hand-written TABLE/ARROWS consts died with #173). The `chords` parameter
// (#174) replaces them at call time with the settings-loaded effective
// table; the default parameter IS that same table.

/// The letter of a physical key code ('KeyZ' -> 'z'), or null for anything
/// else (arrows keep their named `key`; digits/Intl keys match no shortcut).
function codeLetter(code: string | undefined): string | null {
  const m = code?.match(/^Key([A-Z])$/)
  return m != null ? m[1].toLowerCase() : null
}

/// The `activeTag` matchShortcut should see for a focused element: real text
/// fields (INPUT/TEXTAREA) suppress shortcuts — EXCEPT xterm's hidden helper
/// textarea, which is how the terminal itself holds focus. Treating it like a
/// text field silenced every shortcut the moment a panel was clicked into
/// (#40 HITL: "the keyboard shortcut does not work").
export function activeTagOf(el: Element | null): string | null {
  if (el == null) return null
  if (el.tagName === 'TEXTAREA' && el.classList.contains('xterm-helper-textarea')) {
    return null
  }
  return el.tagName
}

/// Match a keyboard event against the EFFECTIVE chord table (the saved
/// overrides merged over the registry defaults — the merge happens here so
/// the caller can hand the raw settings map). With no overrides the table
/// is the registry defaults and every match is byte-identical to
/// pre-2.2.0.
export function matchShortcut(
  e: ShortcutEvent,
  chords: Record<string, string> = {},
): ActionId | null {
  const effective = effectiveBindings(chords)
  const tables = tablesFromChords(effective)
  // Typing a workspace name must never trigger a shortcut.
  if (e.activeTag === 'INPUT' || e.activeTag === 'TEXTAREA') return null
  // Meta+, opens Settings (#39 follow-up) — the macOS preferences convention.
  // Meta ONLY: Ctrl+, and a plain comma stay free for the terminal.
  if (e.key === ',' && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey)
    return tables.metaComma
  // macOS alias (plan decision 3, #174): Cmd+Shift+P ALSO opens the
  // palette while its effective binding is still the default Ctrl+Shift+P
  // — the PRD's literal "Cmd/Ctrl+Shift+P" reading. HITL can drop this
  // alias with one edit (this comment + the line below).
  if (
    isMacosPlatform() &&
    effective['open-command-palette'] === 'Ctrl+Shift+P' &&
    e.metaKey &&
    e.shiftKey &&
    !e.ctrlKey &&
    !e.altKey &&
    (e.key.toLowerCase() === 'p' || e.code === 'KeyP')
  )
    return 'open-command-palette'
  // Ctrl+Shift is the required modifier pair; Alt/Meta combos are left alone.
  if (!(e.ctrlKey && e.shiftKey) || e.altKey || e.metaKey) return null
  if (tables.arrows[e.key] != null) return tables.arrows[e.key]
  // The reported `key` wins; the physical `code` is the macOS fallback for
  // the exotic text-input characters ⌃⇧ combos produce there.
  const byKey = tables.letters[e.key.toLowerCase()]
  if (byKey != null) return byKey
  const letter = codeLetter(e.code)
  return letter != null ? tables.letters[letter] ?? null : null
}
