// appMenus — the app's menu tree as DATA (v2.3.0, stories #82–#84; the
// "AppMenus" deep module the master PRD names).
//
// THE #84 STANDING RULE, MADE STRUCTURAL: the menus are the complete map of
// the app — every action the registry knows appears in the tree below at
// least once, and every future feature that registers an action (the
// v2.2.0 standing expectation) MUST extend this map in the same change.
// Two guards enforce it, the twins of the registry's own guarantees:
//   - the type-level MENU_MAP_COVERS_EVERY_ACTION const below fails the
//     BUILD when a registered action (rebindable or menu-only) has no
//     entry in the declared tree;
//   - the runtime assertMenuMapCoversEveryAction() walk re-checks the same
//     set — the test suite's half of the guarantee.
// A feature registered without a menu entry fails the build, not a HITL
// review. The rule is recorded here as standing, from v2.3.0 onward.
//
// TWO RENDER SURFACES, ONE MAP (v2.3.0 plan decision 2): macOS builds the
// native menu bar from menuSectionsFor('mac', …) via src/appMenuBar.ts;
// Windows/Linux render the same sections as the ☰ dropdown
// (src/AppMenuDropdown.tsx). Execution is never the map's business: both
// surfaces dispatch the item's id through the shell's dispatchShortcut /
// dispatchMenuAction seams.
//
// PURE MODULE: no I/O, no DOM, no React. The dynamic sources (the detected
// shells, the Help links) are named in the tree and injected as data
// parameters at render/build time — never inlined, so the module stays
// trivially unit-testable. The icons are data (component pointers), the
// same convention actionRegistry.ts uses.

import type { TablerIcon } from '@tabler/icons-react'
import {
  ALL_ACTION_IDS,
  DEFAULT_BINDINGS,
  MENU_ACTIONS,
  REGISTRY,
  parseChord,
  type ActionId,
  type MenuActionId,
} from './actionRegistry'

// Which render surface is asking: the macOS native bar ('mac') or the
// Windows/Linux ☰ dropdown ('other'). isMacOS() decides, the shell passes
// it through (the platform.ts gate — never a second UA sniff here).
export type MenuPlatform = 'mac' | 'other'

// The predefined (native-role) items the declared tree may reference. The
// strings are Tauri's PredefinedMenuItem kinds verbatim — the builder
// passes them straight through; 'About' builds with no metadata. Roles
// route into the focused webview on macOS (plan decision 4); the ☰
// dropdown never renders them (menuSectionsFor filters them out on
// 'other').
export type MenuRole =
  | 'Undo'
  | 'Redo'
  | 'Cut'
  | 'Copy'
  | 'Paste'
  | 'SelectAll'
  | 'Hide'
  | 'HideOthers'
  | 'ShowAll'
  | 'Quit'
  | 'About'

// The declared tree's item kinds: an id reference (a rebindable ActionId or
// a menu-only MenuActionId), a separator, a native role, or a submenu. A
// submenu is either STATIC (`items` — e.g. the Agents View placement trio)
// or DYNAMIC (`source` — the shell picker's items come from the detected-
// shell list at render time, so the tree only NAMES the source and carries
// the MenuActionId every dynamic item dispatches with; the pick's shell
// rides the item's value).
export type MenuItemSpec =
  | { kind: 'action'; id: ActionId }
  | { kind: 'menu-action'; id: MenuActionId; value?: string }
  | { kind: 'separator' }
  | { kind: 'role'; role: MenuRole }
  | {
      kind: 'submenu'
      label: string
      id?: MenuActionId
      source?: 'detected-shells'
      items?: readonly MenuItemSpec[]
    }

export type MenuSectionSpec = {
  id: string
  label: string
  items: readonly MenuItemSpec[]
}

// The macOS APP submenu (About / Hide / Quit) — declared here so the
// completeness walk covers it too, but it is NOT part of
// menuSectionsFor's output: it is native-bar material (the app menu is the
// first submenu on macOS only; Windows/Linux have no counterpart). The
// native builder prepends it; the ☰ dropdown never sees it. `as const
// satisfies` keeps the id literals ON the type (the type-level #84 check
// reads them) while still validating the declared shape.
export const APP_MENU_SECTION = {
  id: 'app',
  label: 'umux',
  items: [
    { kind: 'role', role: 'About' },
    { kind: 'separator' },
    { kind: 'role', role: 'Hide' },
    { kind: 'role', role: 'HideOthers' },
    { kind: 'role', role: 'ShowAll' },
    { kind: 'separator' },
    { kind: 'role', role: 'Quit' },
  ],
} as const satisfies MenuSectionSpec

// THE MENU MAP — sections File / Edit / View / Help in display order. This
// is the platform-NEUTRAL superset: the Edit section carries BOTH the
// native roles (macOS renders them) AND the terminal clipboard actions
// (Windows/Linux render those); menuSectionsFor keeps exactly one flavor
// per platform. Every ActionId (11) and every MenuActionId appears here at
// least once — the two guards below hold the line. `as const satisfies`
// keeps the id literals ON the type (the type-level #84 check reads them)
// while still validating the declared shape.
export const MENU_SECTIONS = [
  {
    id: 'file',
    label: 'File',
    items: [
      { kind: 'action', id: 'new-workspace' },
      { kind: 'action', id: 'new-tab' },
      { kind: 'separator' },
      // The per-tab shell picker (#78) as a submenu: the items are the
      // DETECTED shells, resolved by the renderer from the same list the
      // tab-bar arrow dropdown feeds from.
      {
        kind: 'submenu',
        label: 'New tab in shell',
        id: 'new-tab-in-shell',
        source: 'detected-shells',
      },
      { kind: 'separator' },
      { kind: 'action', id: 'split-horizontal' },
      { kind: 'action', id: 'split-vertical' },
      { kind: 'action', id: 'toggle-zoom' },
      { kind: 'separator' },
      { kind: 'action', id: 'close-panel' },
    ],
  },
  {
    id: 'edit',
    label: 'Edit',
    items: [
      // macOS: the predefined roles route into the focused webview — real
      // xterm clipboard value, zero new code (plan decision 4).
      { kind: 'role', role: 'Undo' },
      { kind: 'role', role: 'Redo' },
      { kind: 'separator' },
      { kind: 'role', role: 'Cut' },
      { kind: 'role', role: 'Copy' },
      { kind: 'role', role: 'Paste' },
      { kind: 'separator' },
      { kind: 'role', role: 'SelectAll' },
      { kind: 'separator' },
      // Windows/Linux: the ☰'s Copy/Paste act on the FOCUSED panel through
      // the exact paths TerminalSurface already runs (plan decision 4).
      { kind: 'menu-action', id: 'terminal-copy' },
      { kind: 'menu-action', id: 'terminal-paste' },
    ],
  },
  {
    id: 'view',
    label: 'View',
    items: [
      // The v1.6.0 sidebar switches, as menu entries with live checkmarks.
      { kind: 'menu-action', id: 'toggle-tab-branch' },
      { kind: 'menu-action', id: 'toggle-tab-folders' },
      { kind: 'separator' },
      // The v2.0.0 Agents View placement (#152), as a static submenu — one
      // item per placement value; the pick applies through the same
      // settings key the Settings dialog uses.
      {
        kind: 'submenu',
        label: 'Agents View placement',
        items: [
          { kind: 'menu-action', id: 'agents-view-placement', value: 'off' },
          { kind: 'menu-action', id: 'agents-view-placement', value: 'docked' },
          { kind: 'menu-action', id: 'agents-view-placement', value: 'separate' },
        ],
      },
      { kind: 'separator' },
      { kind: 'action', id: 'next-workspace' },
      { kind: 'action', id: 'prev-workspace' },
      { kind: 'action', id: 'jump-to-unread' },
      { kind: 'separator' },
      { kind: 'action', id: 'open-command-palette' },
      { kind: 'menu-action', id: 'open-shortcut-editor' },
      { kind: 'menu-action', id: 'customize-view-labels' },
      { kind: 'action', id: 'open-settings' },
    ],
  },
  {
    id: 'help',
    label: 'Help',
    items: [
      // The links' URLs are dynamic sources (injected at render time) —
      // never inlined into the pure map.
      { kind: 'menu-action', id: 'open-website' },
      { kind: 'menu-action', id: 'open-repo' },
      { kind: 'menu-action', id: 'open-changelog' },
    ],
  },
] as const satisfies ReadonlyArray<MenuSectionSpec>

// --- The #84 standing rule, structural ---------------------------------------

// Type-level half: collect every id literal declared in the tree (action
// items, menu-action items, and dynamic submenus' own ids) and demand the
// whole action union sits inside it. A registered action without a menu
// entry stops compiling on this assignment alone. The conditional walk
// distributes over the tree's literal unions: CollectItems unwraps an
// array level (sections, then items), CollectNode matches one node — a
// submenu's OPTIONAL id is only collected when actually declared
// (`'id' extends keyof T`).
type DeclaredIds =
  | CollectItems<typeof MENU_SECTIONS>
  | CollectItems<typeof APP_MENU_SECTION>
type CollectItems<T> = T extends readonly (infer U)[] ? CollectNode<U> : never
type CollectNode<T> = T extends { kind: 'action'; id: infer I }
  ? I
  : T extends { kind: 'menu-action'; id: infer I }
    ? I
    : T extends { kind: 'submenu'; items?: infer Inner }
      ?
          | ('id' extends keyof T
              ? Exclude<T['id'], undefined> extends MenuActionId
                ? Exclude<T['id'], undefined>
                : never
              : never)
          | CollectItems<Inner>
      // Anything else carrying items is a SECTION — recurse into it.
      : T extends { items: infer Inner }
        ? CollectItems<Inner>
        : never
type MenuMapCoversCheck = ActionId | MenuActionId extends DeclaredIds
  ? true
  : false
export const MENU_MAP_COVERS_EVERY_ACTION: MenuMapCoversCheck = true

// Runtime half — the walk the test suite runs (and any surface may re-run
// before rendering): every id in ALL_ACTION_IDS must appear at least once
// in the declared sections. Throws naming the missing ids, so a failure is
// readable, not silent.
export function assertMenuMapCoversEveryAction(): void {
  const declared = new Set<string>()
  const walk = (items: readonly MenuItemSpec[]): void => {
    for (const item of items) {
      if (item.kind === 'action' || item.kind === 'menu-action') {
        declared.add(item.id)
      } else if (item.kind === 'submenu') {
        if (item.id != null) declared.add(item.id)
        if (item.items != null) walk(item.items)
      }
    }
  }
  walk(MENU_SECTIONS.flatMap((s): readonly MenuItemSpec[] => s.items))
  walk(APP_MENU_SECTION.items)
  const missing = ALL_ACTION_IDS.filter((id) => !declared.has(id))
  if (missing.length > 0) {
    throw new Error(
      `the #84 standing rule: actions registered without a menu entry: ${missing.join(', ')}`,
    )
  }
}

// --- The renderable shape -----------------------------------------------------

// What menuSectionsFor returns: the declared tree with labels, icons and
// bindings resolved from the registry defs (one resolution for both
// surfaces), the Edit section cut down to the platform's flavor, and the
// dynamic sources injected. The ☰ dropdown reads `checked` state from live
// settings ITSELF (id + value are on the item); the native bar ignores it.
export type MenuItemView =
  | {
      kind: 'action'
      id: ActionId
      label: string
      icon: TablerIcon
      chord: string | null
    }
  | {
      kind: 'menu-action'
      id: MenuActionId
      label: string
      icon: TablerIcon
      value?: string
    }
  | { kind: 'separator' }
  | { kind: 'role'; role: MenuRole }
  | {
      kind: 'submenu'
      label: string
      id?: MenuActionId
      items: readonly MenuItemView[]
    }

export type MenuSectionView = {
  id: string
  label: string
  items: readonly MenuItemView[]
}

// The dynamic sources the renderer injects (plan decision 1: named in the
// tree, provided by the caller — the module never detects shells or holds
// URLs itself).
export type MenuDynamicSources = {
  // The File ▸ shell picker's items: the detected shells already through
  // the tabShellOptions shape (label + the exact spawn value).
  shells: ReadonlyArray<{ label: string; value: string }>
  // The Help links' targets (whatsNew.ts holds the canonical URLs).
  links: { website: string; repo: string; changelog: string }
}

const ACTION_DEFS = new Map(REGISTRY.map((d) => [d.id, d]))
const MENU_ACTION_DEFS = new Map(MENU_ACTIONS.map((d) => [d.id, d]))

// Platform cut for the Edit section: the native roles belong to macOS, the
// terminal clipboard actions belong everywhere else. File/View/Help pass
// through untouched — the AC "menuSectionsFor output differs only in the
// Edit section between platforms" falls out of this one rule.
function editItemAllowed(item: MenuItemSpec, platform: MenuPlatform): boolean {
  if (item.kind === 'role') return platform === 'mac'
  if (
    item.kind === 'menu-action' &&
    (item.id === 'terminal-copy' || item.id === 'terminal-paste')
  ) {
    return platform === 'other'
  }
  return true
}

function resolveItem(
  item: MenuItemSpec,
  sectionId: string,
  platform: MenuPlatform,
  sources: MenuDynamicSources,
  bindings: Record<ActionId, string>,
): MenuItemView | null {
  if (sectionId === 'edit' && !editItemAllowed(item, platform)) return null
  switch (item.kind) {
    case 'separator':
      return { kind: 'separator' }
    case 'role':
      return { kind: 'role', role: item.role }
    case 'action': {
      const def = ACTION_DEFS.get(item.id)
      if (def == null) return null
      return {
        kind: 'action',
        id: item.id,
        label: def.label,
        icon: def.icon,
        chord: bindings[item.id] ?? null,
      }
    }
    case 'menu-action': {
      const def = MENU_ACTION_DEFS.get(item.id)
      if (def == null) return null
      // The Help links' URLs ride the item as the dispatch value.
      const value =
        item.value ??
        (item.id === 'open-website'
          ? sources.links.website
          : item.id === 'open-repo'
            ? sources.links.repo
            : item.id === 'open-changelog'
              ? sources.links.changelog
              : undefined)
      return {
        kind: 'menu-action',
        id: item.id,
        label: def.label,
        icon: def.icon,
        ...(value !== undefined ? { value } : {}),
      }
    }
    case 'submenu': {
      if (item.items != null) {
        const items = item.items
          .map((child) => resolveItem(child, sectionId, platform, sources, bindings))
          .filter((v): v is MenuItemView => v != null)
        return { kind: 'submenu', label: item.label, items }
      }
      if (item.source === 'detected-shells') {
        // The dynamic shell picker: one menu-action item per detected
        // shell, the spawn value riding each item (labeled with the shell
        // option's label, exactly what the tab-bar arrow dropdown offers).
        const items: MenuItemView[] = sources.shells.map((o) => ({
          kind: 'menu-action',
          id: 'new-tab-in-shell' as MenuActionId,
          label: o.label,
          icon: MENU_ACTION_DEFS.get('new-tab-in-shell')?.icon as TablerIcon,
          value: o.value,
        }))
        return { kind: 'submenu', label: item.label, id: item.id, items }
      }
      return null
    }
  }
}

/// The platform-renderable sections (plan decision 2): both surfaces render
/// THIS output — the macOS native bar from 'mac', the ☰ dropdown from
/// 'other'. The macOS app submenu is NOT in the output (it is native-bar
/// material; APP_MENU_SECTION is the builder's input). `bindings` defaults
/// to the registry defaults — callers pass effectiveBindings(settings.shortcuts)
/// so rebinding is reflected wherever the map is rendered.
export function menuSectionsFor(
  platform: MenuPlatform,
  sources: MenuDynamicSources,
  bindings: Record<ActionId, string> = DEFAULT_BINDINGS,
): ReadonlyArray<MenuSectionView> {
  const sections: MenuSectionView[] = []
  for (const section of MENU_SECTIONS) {
    const items = section.items
      .map((item) => resolveItem(item, section.id, platform, sources, bindings))
      .filter((v): v is MenuItemView => v != null)
    sections.push({ id: section.id, label: section.label, items })
  }
  return sections
}

// --- chordToAccelerator --------------------------------------------------------
//
// The chord grammar → Tauri accelerator string (plan decision 2: the
// native labels carry the same binding the webview matcher runs). Tauri's
// menu accelerator grammar (muda) takes "+"-separated modifiers (Ctrl /
// Shift / Alt / Cmd|Meta) and a key token; our canonical chords are
// `Ctrl+Shift+<key>` and `Meta+,`. The mapping is TOTAL and honest:
//   - Ctrl stays Ctrl (macOS's ⌃ — the webview matcher fires on ctrlKey,
//     so the native label must name Ctrl, not Cmd, for the chord to hold);
//   - Meta maps to Cmd (the macOS preferences slot ⌘,);
//   - letters keep their uppercase, digits and Arrow* pass through;
//   - the comma key becomes "Comma" (the accelerator token);
//   - anything failing parseChord returns null — an item with no
//     accelerator renders without a shortcut line, never a broken string.
export function chordToAccelerator(chord: string): string | null {
  const parsed = parseChord(chord)
  if (parsed == null) return null
  const mods: string[] = []
  if (parsed.ctrl) mods.push('Ctrl')
  if (parsed.shift) mods.push('Shift')
  if (parsed.meta) mods.push('Cmd')
  mods.push(parsed.key === ',' ? 'Comma' : parsed.key)
  return mods.join('+')
}
