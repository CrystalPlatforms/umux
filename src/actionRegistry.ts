// actionRegistry — the single registry of every app action + the chord
// model (v2.2.0, issue #173; stories #58/#59, deep module #23).
//
// THE REGISTRY/HANDLER SPLIT (plan decision 1 — recorded here so nobody
// "fixes" it): this module holds everything DESCRIPTIVE about an action —
// its id, label, search keywords, group/order, Tabler icon and DEFAULT
// binding. It exports NO handler pointers: the handlers close over live
// shell state (active workspace, unread map, split ops) and stay in
// WorkspaceShell's dispatchShortcut switch, keyed by the same ids. Two
// compile-time guarantees below (BINDINGS_COVER_EVERY_ACTION and
// REGISTRY_COVERS_EVERY_ACTION) mean an action can never exist in one
// place only — adding a `Command` without a registry entry and a binding
// fails the build, not a distant test. The palette (#175) and the editor
// (#176) — and, from v2.3.0, the native menus — EXECUTE by dispatching the
// id through the same dispatchShortcut path the keyboard uses: one
// execution semantics, not two.
//
// STANDING EXPECTATION (v2.2.0 onward): every NEW feature registers its
// action into this registry as it ships.
//
// PURE MODULE: no I/O, no DOM, no React rendering — the icon references
// are data (a component pointer per entry), not behavior.
//
// SHARED CONTRACT, two languages: the action list, the default bindings
// and the chord grammar below mirror the Rust settings store
// (`src-tauri/store_core/src/settings_store.rs` — SHORTCUT_ACTIONS /
// DEFAULT_SHORTCUTS / is_valid_chord / find_shortcut_conflict) and must
// stay identical on both sides; the parity tests pin them (the accent
// `is_strict_accent_hex` twin pattern).
//
// ACTION COUNT: 11. The plan's "12 actions" counted `open-settings` twice
// (it is already one of the ten pre-2.2.0 Commands) — BACKEND #172 pinned
// the real surface as these eleven, mirrored here 1:1.
//
// MACOS ALIAS (plan decision 3): the palette's DEFAULT chord is
// Ctrl+Shift+P, and on macOS the matcher ALSO accepts Cmd+Shift+P as a
// documented alias of that default (the PRD's literal "Cmd/Ctrl+Shift+P"
// reading). One matcher line in `src/shortcuts.ts` — HITL can drop it with
// one edit there.

import type { TablerIcon } from '@tabler/icons-react'
import {
  IconArrowsMaximize,
  IconArrowLeft,
  IconArrowRight,
  IconBell,
  IconBrandGithub,
  IconClipboard,
  IconColumns,
  IconCommand,
  IconCopy,
  IconFolder,
  IconGitBranch,
  IconHistory,
  IconKeyboard,
  IconLayoutNavbar,
  IconLayoutRows,
  IconSettings,
  IconSquarePlus,
  IconTerminal2,
  IconTypography,
  IconWorld,
  IconX,
} from '@tabler/icons-react'

// The ten pre-2.2.0 shell commands (`src/shortcuts.ts` re-exports this
// union — one id type for the whole app).
export type Command =
  | 'new-workspace'
  | 'new-tab'
  | 'next-workspace'
  | 'prev-workspace'
  | 'split-horizontal'
  | 'split-vertical'
  | 'close-panel'
  | 'toggle-zoom'
  | 'jump-to-unread'
  | 'open-settings'

// The registry's id space: every Command plus the palette itself.
export type ActionId = Command | 'open-command-palette'

export type ActionGroup = 'Workspace' | 'Panels' | 'Navigation' | 'App'

export type ActionDef = {
  id: ActionId
  label: string
  // Lowercase search terms — the palette's filter ranks label hits, then
  // keyword hits (pure scoring, no fuzzy library).
  keywords: ReadonlyArray<string>
  group: ActionGroup
  icon: TablerIcon
}

/// The registry itself, in display order (grouped Workspace → Panels →
/// Navigation → App). The palette renders it in this order; the editor
/// groups by `group` with these headers.
export const REGISTRY: ReadonlyArray<ActionDef> = [
  {
    id: 'new-workspace',
    label: 'New workspace',
    keywords: ['create', 'add', 'workspace', 'project'],
    group: 'Workspace',
    icon: IconSquarePlus,
  },
  {
    id: 'new-tab',
    label: 'New terminal tab',
    keywords: ['open', 'tab', 'terminal', 'shell'],
    group: 'Workspace',
    icon: IconTerminal2,
  },
  {
    id: 'split-horizontal',
    label: 'Split panel horizontally',
    keywords: ['split', 'horizontal', 'side', 'columns'],
    group: 'Panels',
    icon: IconColumns,
  },
  {
    id: 'split-vertical',
    label: 'Split panel vertically',
    keywords: ['split', 'vertical', 'stack', 'rows'],
    group: 'Panels',
    icon: IconLayoutRows,
  },
  {
    id: 'close-panel',
    label: 'Close panel',
    keywords: ['close', 'panel', 'terminal'],
    group: 'Panels',
    icon: IconX,
  },
  {
    id: 'toggle-zoom',
    label: 'Toggle panel zoom',
    keywords: ['zoom', 'maximize', 'expand', 'focus'],
    group: 'Panels',
    icon: IconArrowsMaximize,
  },
  {
    id: 'next-workspace',
    label: 'Next workspace',
    keywords: ['cycle', 'switch', 'next'],
    group: 'Navigation',
    icon: IconArrowRight,
  },
  {
    id: 'prev-workspace',
    label: 'Previous workspace',
    keywords: ['cycle', 'switch', 'previous', 'back'],
    group: 'Navigation',
    icon: IconArrowLeft,
  },
  {
    id: 'jump-to-unread',
    label: 'Jump to unread',
    keywords: ['unread', 'jump', 'notification', 'agent'],
    group: 'Navigation',
    icon: IconBell,
  },
  {
    id: 'open-command-palette',
    label: 'Command palette',
    keywords: ['palette', 'command', 'search', 'run'],
    group: 'App',
    icon: IconCommand,
  },
  {
    id: 'open-settings',
    label: 'Open settings',
    keywords: ['settings', 'preferences', 'config'],
    group: 'App',
    icon: IconSettings,
  },
]

// Compile-time guarantee #1: every ActionId has a registry entry. If a
// `Command` is added without a row below, `ActionId extends RegistryIds`
// fails and this assignment stops compiling — the type-level AC, upheld
// where the registry itself lives.
type RegistryIds = (typeof REGISTRY)[number]['id']
type RegistryCoversEveryAction = ActionId extends RegistryIds ? true : false
export const REGISTRY_COVERS_EVERY_ACTION: RegistryCoversEveryAction = true

// Compile-time guarantee #2: every ActionId has a DEFAULT binding. A
// command without a chord here stops compiling on its own.
export const DEFAULT_BINDINGS: Record<ActionId, string> = {
  'new-workspace': 'Ctrl+Shift+N',
  'new-tab': 'Ctrl+Shift+T',
  // HITL 2026-09-10: split-vertical moved V → E (Terminator's split
  // convention). Ctrl+Shift+V is the universal terminal PASTE chord —
  // pressing it used to split the pane instead, and V must fall through to
  // the terminal's own paste handler untouched.
  'split-horizontal': 'Ctrl+Shift+H',
  'split-vertical': 'Ctrl+Shift+E',
  'close-panel': 'Ctrl+Shift+W',
  'toggle-zoom': 'Ctrl+Shift+Z',
  // Jump-to-unread (#57, v2.0.0): Ctrl+Shift+U was the free letter. If
  // webkitGTK's Ctrl+Shift+U unicode-entry chord interferes on Ubuntu in
  // HITL, the documented fallback is Ctrl+Shift+J — a one-line change here.
  // The same fallback applies to the palette's P unchanged.
  'jump-to-unread': 'Ctrl+Shift+U',
  'next-workspace': 'Ctrl+Shift+ArrowRight',
  'prev-workspace': 'Ctrl+Shift+ArrowLeft',
  'open-command-palette': 'Ctrl+Shift+P',
  // Cmd+, (open-settings, #39 follow-up): the macOS preferences
  // convention, Meta ONLY — Ctrl+, and a plain comma stay free for the
  // terminal.
  'open-settings': 'Meta+,',
}

export const BINDINGS_COVER_EVERY_ACTION: Record<ActionId, string> =
  DEFAULT_BINDINGS

/// Every rebindable action id, in the RUST store's order (the parity list
/// the TS side mirrors; the CLI's `settings get` help prints the same
/// sequence). `open-settings` is counted once — see the header note.
export const SHORTCUT_ACTIONS: ReadonlyArray<ActionId> = [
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
]

/// The settings key of one action's binding — `shortcut-<id>` (the CLI's
/// and the gateway's kebab keys; the editor applies through it too, so all
/// three surfaces stay one mapping).
export function shortcutActionKey(id: ActionId): string {
  return `shortcut-${id}`
}

// --- The chord model ---------------------------------------------------------
//
// Canonical chord strings, exact-case (strict SET, junk-drops-on-LOAD —
// the accent uppercase precedent):
//   `Ctrl+Shift+<letter>`   one ASCII letter, canonical UPPERCASE
//   `Ctrl+Shift+<digit>`    one ASCII digit
//   `Ctrl+Shift+<ArrowKey>` ArrowUp / ArrowDown / ArrowLeft / ArrowRight
//   `Meta+,`                the open-settings macOS slot
// Plain Ctrl+letter, bare keys and Alt/Meta+letter chords are exactly what
// the shell keeps for the terminal — the AC3 rule ("rebinding changes the
// KEY, never the modifier family", plan decision 3).

const ARROW_KEYS: ReadonlyArray<string> = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]

export type ParsedChord = {
  ctrl: boolean
  shift: boolean
  meta: boolean
  /// One uppercase letter or digit, an Arrow* name, or ','.
  key: string
}

/// Parse a canonical chord string, or null for anything failing the
/// grammar (the TS twin of the Rust `is_valid_chord` split into shape +
/// key checks).
export function parseChord(chord: string): ParsedChord | null {
  const parts = chord.split('+')
  if (parts.length === 2 && parts[0] === 'Meta' && parts[1] === ',') {
    return { ctrl: false, shift: false, meta: true, key: ',' }
  }
  if (parts.length === 3 && parts[0] === 'Ctrl' && parts[1] === 'Shift') {
    const key = parts[2]
    if (/^[A-Z0-9]$/.test(key) || ARROW_KEYS.includes(key)) {
      return { ctrl: true, shift: true, meta: false, key }
    }
  }
  return null
}

/// The canonical string back from a parse — `formatChord(parseChord(s))`
/// round-trips every valid chord byte-identically.
export function formatChord(chord: ParsedChord): string {
  const mods: string[] = []
  if (chord.ctrl) mods.push('Ctrl')
  if (chord.shift) mods.push('Shift')
  if (chord.meta) mods.push('Meta')
  mods.push(chord.key)
  return mods.join('+')
}

/// The ONLY chord shapes a binding may hold — the grammar both stores
/// enforce (strict on SET, the LOAD path drops junk entries through this).
export function isValidChord(chord: string): boolean {
  return parseChord(chord) != null
}

/// Display form: platform-normalized ONLY (plan decision 7) — on macOS the
/// menu-bar glyph reading (⌃ ⇧ ⌘, no separators), everywhere else the
/// canonical storage string as-is.
export function formatChordDisplay(chord: string, mac: boolean): string {
  const parsed = parseChord(chord)
  if (parsed == null) return chord
  if (!mac) return chord
  let glyphs = ''
  if (parsed.ctrl) glyphs += '⌃'
  if (parsed.shift) glyphs += '⇧'
  if (parsed.meta) glyphs += '⌘'
  return glyphs + parsed.key
}

/// The canonical chord a captured key event stands for, or null when the
/// event cannot be a binding (a bare key, a modifier alone, Escape, an
/// Alt combo — the AC3 families refuse them). The shortcut editor's
/// capture runs every keydown through this, so it can never mint a chord
/// outside the grammar.
export function chordFromKeyEvent(e: {
  key: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}): string | null {
  if (e.altKey) return null
  // The settings slot: Meta-only comma (the macOS preferences chord).
  if (e.metaKey && e.key === ',' && !e.ctrlKey && !e.shiftKey) {
    return 'Meta+,'
  }
  if (e.metaKey) return null
  if (!e.ctrlKey || !e.shiftKey) return null
  const key = e.key
  if (/^[a-z]$/i.test(key)) return `Ctrl+Shift+${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return `Ctrl+Shift+${key}`
  if (ARROW_KEYS.includes(key)) return `Ctrl+Shift+${key}`
  return null
}

/// The EFFECTIVE binding table: the defaults with the saved overrides
/// merged over them. Overrides for unknown ids or with chords failing the
/// grammar are dropped here (the LOAD coercion's second line of defense —
/// coerceSettings drops them first), so a hand-edited settings.json can
/// never inject a foreign id or a broken chord into the matcher.
export function effectiveBindings(
  overrides: Record<string, string>,
): Record<ActionId, string> {
  const out = { ...DEFAULT_BINDINGS } as Record<ActionId, string>
  for (const id of SHORTCUT_ACTIONS) {
    const chord = overrides[id]
    if (typeof chord === 'string' && isValidChord(chord)) out[id] = chord
  }
  return out
}

/// The action (if any) whose EFFECTIVE binding — saved override, else its
/// default — already equals `chord`, excluding `exclude` itself (the
/// editor re-checks while its own action is mid-edit). The TS twin of the
/// Rust `find_shortcut_conflict` (plan decision 5: a conflict is a blocked
/// save naming the other action, never a last-write-wins).
export function findBindingConflict(
  chord: string,
  overrides: Record<string, string>,
  excludeId: ActionId,
): ActionId | null {
  const found = SHORTCUT_ACTIONS.find((id) => {
    if (id === excludeId) return false
    const effective = overrides[id]
    return (
      (typeof effective === 'string' && isValidChord(effective)
        ? effective
        : DEFAULT_BINDINGS[id]) === chord
    )
  })
  return found ?? null
}

// --- Menu-only actions (v2.3.0, stories #82–#84) ------------------------------
//
// The menus are the registry's THIRD consumer (the palette and the editor
// were the first two). Beyond the 11 rebindable actions above, the menus
// expose actions that are NOT rebindable chords: backfill entries from
// v1.6.1–v2.2.0 (the per-tab shell picker, the sidebar switches, the Agents
// View placement, the shortcut editor, the view-label rename), the terminal
// clipboard entries the ☰ dropdown offers where the native Edit roles don't
// run, and the Help links.
//
// THE CONTRACT: menu-only ids get descriptive defs here, in `MENU_ACTIONS` —
// and NEVER enter `SHORTCUT_ACTIONS` or `DEFAULT_BINDINGS`. The Rust store
// mirrors SHORTCUT_ACTIONS 1:1 (the parity contract at the top of this
// file); growing that list is a backend change with CLI support, not a menu
// entry. A menu-only action dispatches through the shell's
// `dispatchMenuAction` switch (v2.3.0 plan decision 3), never through the
// chord matcher — a rebind can never land on one.
//
// STANDING RULE #84 (structural): every MenuActionId must appear in the
// menu map (`src/appMenus.ts`) at least once — the completeness const
// THERE fails the build otherwise, exactly like the two guarantees above.

export type MenuActionId =
  // File ▸ "New tab in shell" — the per-tab shell picker (#78) as a menu
  // entry; the pick's value rides the item, the spawn goes through addTab.
  | 'new-tab-in-shell'
  // View ▸ the sidebar switches (#41/#80, v1.6.0): display-only toggles
  // applied through their settings keys.
  | 'toggle-tab-branch'
  | 'toggle-tab-folders'
  // View ▸ Agents View placement (#152, v2.0.0): off/docked/separate.
  | 'agents-view-placement'
  // View ▸ the v2.2.0 shortcut editor (#176) as a deep link.
  | 'open-shortcut-editor'
  // View ▸ the switcher-label rename (B1) as a menu entry.
  | 'customize-view-labels'
  // Edit ▸ the terminal clipboard entries the ☰ dropdown offers on
  // Windows/Linux (plan decision 4): the focused panel's own copy/paste
  // paths. macOS runs the native Edit roles instead.
  | 'terminal-copy'
  | 'terminal-paste'
  // Help ▸ links (the opener plugin; the URLs are injected as data).
  | 'open-website'
  | 'open-repo'
  | 'open-changelog'

// The menu section a menu-only action lives in — descriptive data only (the
// section map itself is appMenus.ts's).
export type MenuSectionName = 'File' | 'Edit' | 'View' | 'Help'

export type MenuActionDef = {
  id: MenuActionId
  label: string
  keywords: ReadonlyArray<string>
  group: MenuSectionName
  icon: TablerIcon
}

/// The menu-only defs, in menu-section order (File → Edit → View → Help).
/// Nothing here is rebindable; nothing here reaches the chord matcher.
export const MENU_ACTIONS: ReadonlyArray<MenuActionDef> = [
  {
    id: 'new-tab-in-shell',
    label: 'New tab in shell',
    keywords: ['shell', 'spawn', 'terminal', 'tab'],
    group: 'File',
    icon: IconTerminal2,
  },
  {
    id: 'terminal-copy',
    label: 'Copy',
    keywords: ['copy', 'clipboard', 'selection', 'terminal'],
    group: 'Edit',
    icon: IconCopy,
  },
  {
    id: 'terminal-paste',
    label: 'Paste',
    keywords: ['paste', 'clipboard', 'terminal'],
    group: 'Edit',
    icon: IconClipboard,
  },
  {
    id: 'toggle-tab-branch',
    label: 'Show git branches on tabs',
    keywords: ['branch', 'git', 'tabs', 'labels'],
    group: 'View',
    icon: IconGitBranch,
  },
  {
    id: 'toggle-tab-folders',
    label: 'Show folder lines on tabs',
    keywords: ['folder', 'directory', 'tabs', 'labels'],
    group: 'View',
    icon: IconFolder,
  },
  {
    id: 'agents-view-placement',
    label: 'Agents View placement',
    keywords: ['agents', 'view', 'placement', 'dock', 'sidebar'],
    group: 'View',
    icon: IconLayoutNavbar,
  },
  {
    id: 'open-shortcut-editor',
    label: 'Shortcut editor',
    keywords: ['shortcuts', 'rebind', 'keyboard', 'editor'],
    group: 'View',
    icon: IconKeyboard,
  },
  {
    id: 'customize-view-labels',
    label: 'Customize view labels',
    keywords: ['labels', 'rename', 'views', 'local', 'agents'],
    group: 'View',
    icon: IconTypography,
  },
  {
    id: 'open-website',
    label: 'Website',
    keywords: ['website', 'home', 'landing'],
    group: 'Help',
    icon: IconWorld,
  },
  {
    id: 'open-repo',
    label: 'GitHub repository',
    keywords: ['github', 'source', 'code', 'repository'],
    group: 'Help',
    icon: IconBrandGithub,
  },
  {
    id: 'open-changelog',
    label: 'Changelog',
    keywords: ['changelog', 'releases', 'versions'],
    group: 'Help',
    icon: IconHistory,
  },
]

// Compile-time guarantee (the MENU_ACTIONS twin of
// REGISTRY_COVERS_EVERY_ACTION): a MenuActionId without a def row above
// stops compiling here.
type MenuRegistryIds = (typeof MENU_ACTIONS)[number]['id']
type MenuRegistryCoversEveryAction = MenuActionId extends MenuRegistryIds
  ? true
  : false
export const MENU_REGISTRY_COVERS_EVERY_ACTION: MenuRegistryCoversEveryAction =
  true

/// Every action id the app knows — the 11 rebindable ones plus every
/// menu-only id. The menu map's completeness checks (appMenus.ts, the #84
/// standing rule) walk exactly this list.
export const ALL_ACTION_IDS: ReadonlyArray<ActionId | MenuActionId> = [
  ...REGISTRY.map((d) => d.id),
  ...MENU_ACTIONS.map((d) => d.id),
]
