// appMenus — unit suite (v2.3.0, #82–#84).
//
// The menu map is the app's complete action catalog as DATA, and the #84
// standing rule is STRUCTURAL here: every ActionId (the 11 rebindable ones)
// AND every MenuActionId must appear in the declared tree at least once —
// the type-level MENU_MAP_COVERS_EVERY_ACTION const fails the build, the
// runtime assertMenuMapCoversEveryAction() walk is this suite's half.
//
// Behavior pinned here:
//  - THE COMPLETENESS WALK: the guard passes, and the declared id set is
//    EXACTLY ALL_ACTION_IDS — no registered action without a menu entry,
//    and no menu entry pointing at an unregistered id (both would rot).
//  - THE TREE SHAPE: sections File / Edit / View / Help in display order;
//    the macOS app submenu (About / Hide / Quit) is separate — builder
//    material, never part of menuSectionsFor's output.
//  - menuSectionsFor (the renderable shape): the platform cut differs ONLY
//    in the Edit section — roles on 'mac', terminal-copy/paste on 'other';
//    the dynamic sources (shells, Help links) inject as data; the action
//    items carry labels/icons/chords from the registry defs, with the
//    EFFECTIVE bindings (an override shows wherever the map renders).
//  - chordToAccelerator: the grammar → Tauri accelerator mapping — Ctrl
//    stays Ctrl (the webview matcher fires on ctrlKey), Meta+, → Cmd+Comma,
//    letters/digits/arrows pass through, junk → null (an item with no
//    accelerator renders without a shortcut line, never a broken string).

import { describe, expect, it } from 'vitest'
import {
  APP_MENU_SECTION,
  MENU_MAP_COVERS_EVERY_ACTION,
  MENU_SECTIONS,
  assertMenuMapCoversEveryAction,
  chordToAccelerator,
  menuSectionsFor,
  type MenuItemSpec,
  type MenuItemView,
  type MenuSectionSpec,
} from './appMenus'
import {
  ALL_ACTION_IDS,
  DEFAULT_BINDINGS,
  MENU_ACTIONS,
  REGISTRY,
  type ActionId,
} from './actionRegistry'

// The dynamic sources every resolution needs — the module never invents
// them, the caller provides the data.
const SOURCES = {
  shells: [
    { label: 'Bash', value: '/bin/bash' },
    { label: 'Zsh', value: '/usr/bin/zsh' },
  ],
  links: {
    website: 'https://umux.pages.dev',
    repo: 'https://github.com/CrystalPlatforms/umux',
    changelog: 'https://github.com/CrystalPlatforms/umux/releases',
  },
}

/// Every id the declared tree references (action items, menu-action items,
/// and dynamic submenus' own ids) — the runtime twin of the type-level walk.
function declaredIds(sections: ReadonlyArray<MenuSectionSpec>): Set<string> {
  const out = new Set<string>()
  const walk = (items: readonly MenuItemSpec[]): void => {
    for (const item of items) {
      if (item.kind === 'action' || item.kind === 'menu-action') out.add(item.id)
      else if (item.kind === 'submenu') {
        if (item.id != null) out.add(item.id)
        if (item.items != null) walk(item.items)
      }
    }
  }
  for (const s of sections) walk(s.items)
  return out
}

describe('the #84 standing rule (structural completeness)', () => {
  it('the type-level guard holds — the build enforces the map', () => {
    expect(MENU_MAP_COVERS_EVERY_ACTION).toBe(true)
  })

  it('the runtime walk passes: every registered action has a menu entry', () => {
    expect(() => assertMenuMapCoversEveryAction()).not.toThrow()
  })

  it('the declared ids are EXACTLY the registered ones — nothing missing, nothing stray', () => {
    const declared = declaredIds(MENU_SECTIONS)
    declaredIds([APP_MENU_SECTION]).forEach((id) => declared.add(id))
    expect([...declared].sort()).toEqual([...new Set(ALL_ACTION_IDS)].sort())
  })

  it('ALL_ACTION_IDS is the registry (11) plus the menu-only defs, every id unique', () => {
    expect(ALL_ACTION_IDS).toEqual([
      ...REGISTRY.map((d) => d.id),
      ...MENU_ACTIONS.map((d) => d.id),
    ])
    expect(new Set(ALL_ACTION_IDS).size).toBe(ALL_ACTION_IDS.length)
  })

  it('the 11 rebindable ids all appear in the FILE..HELP sections, not only the app submenu', () => {
    const main = declaredIds(MENU_SECTIONS)
    for (const id of REGISTRY.map((d) => d.id)) expect(main.has(id), id).toBe(true)
  })
})

describe('the declared tree shape', () => {
  it('carries File / Edit / View / Help in display order', () => {
    expect(MENU_SECTIONS.map((s) => s.id)).toEqual(['file', 'edit', 'view', 'help'])
    expect(MENU_SECTIONS.map((s) => s.label)).toEqual(['File', 'Edit', 'View', 'Help'])
  })

  it('declares the macOS app submenu SEPARATELY — builder material, not a section', () => {
    expect(APP_MENU_SECTION.id).toBe('app')
    expect(APP_MENU_SECTION.label).toBe('umux')
    expect(MENU_SECTIONS.map((s) => s.id)).not.toContain('app')
    // Roles in order, separators between the groups.
    expect(APP_MENU_SECTION.items.map((i) => i.kind)).toEqual([
      'role', 'separator', 'role', 'role', 'role', 'separator', 'role',
    ])
    const roles = APP_MENU_SECTION.items.flatMap((i) =>
      i.kind === 'role' ? [i.role] : [],
    )
    expect(roles).toEqual(['About', 'Hide', 'HideOthers', 'ShowAll', 'Quit'])
  })

  it('names its dynamic sources instead of inlining them (the module stays pure)', () => {
    // The shell picker submenu declares the source; the links are id
    // references whose URLs arrive as values at render time.
    const file = MENU_SECTIONS.find((s) => s.id === 'file')
    const submenu = (file?.items as readonly MenuItemSpec[]).find(
      (i): i is Extract<MenuItemSpec, { kind: 'submenu' }> => i.kind === 'submenu',
    )
    expect(submenu?.source).toBe('detected-shells')
    expect(submenu?.id).toBe('new-tab-in-shell')
    // No URL strings anywhere in the declared tree.
    expect(JSON.stringify(MENU_SECTIONS)).not.toContain('https://')
  })
})

describe('menuSectionsFor — the renderable shape', () => {
  it('resolves labels, icons and chords from the registry defs (defaults)', () => {
    const sections = menuSectionsFor('other', SOURCES)
    const file = sections.find((s) => s.id === 'file')
    const newWorkspace = file?.items.find(
      (i): i is Extract<MenuItemView, { kind: 'action' }> =>
        i.kind === 'action' && i.id === 'new-workspace',
    )
    expect(newWorkspace?.label).toBe('New workspace')
    expect(newWorkspace?.chord).toBe(DEFAULT_BINDINGS['new-workspace'])
  })

  it('resolves chords from the EFFECTIVE bindings — an override shows in the map', () => {
    const bindings = { ...DEFAULT_BINDINGS, 'split-vertical': 'Ctrl+Shift+Q' }
    const sections = menuSectionsFor('other', SOURCES, bindings)
    const file = sections.find((s) => s.id === 'file')
    const actionById = (id: ActionId) =>
      (file?.items ?? []).find(
        (i): i is Extract<MenuItemView, { kind: 'action' }> =>
          i.kind === 'action' && i.id === id,
      )
    expect(actionById('split-vertical')?.chord).toBe('Ctrl+Shift+Q')
    // The untouched actions keep their defaults.
    expect(actionById('toggle-zoom')?.chord).toBe(DEFAULT_BINDINGS['toggle-zoom'])
  })

  it("mac: the Edit section carries the native ROLES and never the terminal entries", () => {
    const sections = menuSectionsFor('mac', SOURCES)
    const edit = sections.find((s) => s.id === 'edit')
    const kinds = edit?.items.map((i) => i.kind) ?? []
    expect(kinds).not.toContain('menu-action') // no terminal-copy/paste on mac
    const roles = (edit?.items ?? []).flatMap((i) => (i.kind === 'role' ? [i.role] : []))
    expect(roles).toEqual(['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'SelectAll'])
  })

  it("other: the Edit section carries terminal-copy/paste and never the roles", () => {
    const sections = menuSectionsFor('other', SOURCES)
    const edit = sections.find((s) => s.id === 'edit')
    expect((edit?.items ?? []).some((i) => i.kind === 'role')).toBe(false)
    const ids = (edit?.items ?? []).flatMap((i) =>
      i.kind === 'menu-action' ? [i.id] : [],
    )
    expect(ids).toEqual(['terminal-copy', 'terminal-paste'])
  })

  it("the platforms differ ONLY in the Edit section — File/View/Help are identical", () => {
    const mac = menuSectionsFor('mac', SOURCES)
    const other = menuSectionsFor('other', SOURCES)
    expect(mac.map((s) => s.id)).toEqual(other.map((s) => s.id))
    for (const id of ['file', 'view', 'help']) {
      expect(other.find((s) => s.id === id)).toEqual(mac.find((s) => s.id === id))
    }
    expect(other.find((s) => s.id === 'edit')).not.toEqual(mac.find((s) => s.id === 'edit'))
  })

  it("the app submenu is NOT in the output on either platform", () => {
    for (const platform of ['mac', 'other'] as const) {
      expect(menuSectionsFor(platform, SOURCES).map((s) => s.id)).not.toContain('app')
    }
  })

  it('injects the detected shells as the picker submenu items, value riding each item', () => {
    const sections = menuSectionsFor('other', SOURCES)
    const file = sections.find((s) => s.id === 'file')
    const picker = file?.items.find(
      (i): i is Extract<MenuItemView, { kind: 'submenu' }> => i.kind === 'submenu',
    )
    expect(picker?.label).toBe('New tab in shell')
    expect(picker?.items).toHaveLength(2)
    expect(picker?.items[0]).toMatchObject({ id: 'new-tab-in-shell', value: '/bin/bash' })
    expect(picker?.items[1]).toMatchObject({ id: 'new-tab-in-shell', value: '/usr/bin/zsh' })
    // The item labels come from the SHELL LIST (the tabShellOptions shape),
    // not from the registry def.
    const first = picker?.items[0]
    expect(first != null && first.kind === 'menu-action' ? first.label : null).toBe('Bash')
  })

  it('injects the Help links as the dispatch values', () => {
    const sections = menuSectionsFor('other', SOURCES)
    const help = sections.find((s) => s.id === 'help')
    const byId = (id: string) =>
      (help?.items ?? []).find(
        (i): i is Extract<MenuItemView, { kind: 'menu-action' }> =>
          i.kind === 'menu-action' && i.id === id,
      )
    expect(byId('open-website')?.value).toBe(SOURCES.links.website)
    expect(byId('open-repo')?.value).toBe(SOURCES.links.repo)
    expect(byId('open-changelog')?.value).toBe(SOURCES.links.changelog)
  })

  it('resolves the placement submenu as three value-carrying entries', () => {
    const sections = menuSectionsFor('other', SOURCES)
    const view = sections.find((s) => s.id === 'view')
    const submenu = (view?.items ?? []).find(
      (i): i is Extract<MenuItemView, { kind: 'submenu' }> => i.kind === 'submenu',
    )
    const entries = (submenu?.items ?? []).filter(
      (i): i is Extract<MenuItemView, { kind: 'menu-action' }> => i.kind === 'menu-action',
    )
    expect(entries.map((i) => i.value)).toEqual(['off', 'docked', 'separate'])
    expect(entries.every((i) => i.id === 'agents-view-placement')).toBe(true)
  })

  it('carries separators through and keeps the declared item order in File', () => {
    const sections = menuSectionsFor('other', SOURCES)
    const file = sections.find((s) => s.id === 'file')
    const shape = (file?.items ?? []).map((i) =>
      i.kind === 'action' || i.kind === 'menu-action'
        ? i.id
        : i.kind,
    )
    expect(shape).toEqual([
      'new-workspace',
      'new-tab',
      'separator',
      'submenu', // the shell picker — items resolved from the injected list
      'separator',
      'split-horizontal',
      'split-vertical',
      'toggle-zoom',
      'separator',
      'close-panel',
    ])
  })

  it('renders every section on both platforms — no platform drops a section', () => {
    for (const platform of ['mac', 'other'] as const) {
      expect(menuSectionsFor(platform, SOURCES).map((s) => s.id)).toEqual([
        'file',
        'edit',
        'view',
        'help',
      ])
    }
  })
})

describe('chordToAccelerator — the grammar → Tauri accelerator mapping', () => {
  it('maps the Ctrl+Shift families verbatim (Ctrl stays Ctrl — the matcher fires on ctrlKey)', () => {
    expect(chordToAccelerator('Ctrl+Shift+N')).toBe('Ctrl+Shift+N')
    expect(chordToAccelerator('Ctrl+Shift+T')).toBe('Ctrl+Shift+T')
    expect(chordToAccelerator('Ctrl+Shift+5')).toBe('Ctrl+Shift+5')
    expect(chordToAccelerator('Ctrl+Shift+ArrowRight')).toBe('Ctrl+Shift+ArrowRight')
    expect(chordToAccelerator('Ctrl+Shift+ArrowLeft')).toBe('Ctrl+Shift+ArrowLeft')
  })

  it('maps the Meta+, settings slot to Cmd+Comma (the macOS preferences convention)', () => {
    expect(chordToAccelerator('Meta+,')).toBe('Cmd+Comma')
  })

  it('round-trips EVERY default binding into a non-null accelerator', () => {
    for (const [id, chord] of Object.entries(DEFAULT_BINDINGS)) {
      expect(chordToAccelerator(chord), `${id}: ${chord}`).not.toBeNull()
    }
  })

  it('returns null for everything outside the grammar — never a broken string', () => {
    for (const junk of [
      'Ctrl+Q', // plain Ctrl+letter
      'Ctrl+Shift+q', // lowercase letter
      'ctrl+shift+n', // wrong case on the modifiers
      'Meta+;', // the slot is the comma only
      'Ctrl+Shift+Arrowup', // arrow names are exact
      'Ctrl+Shift+F1', // not a letter/digit/arrow
      'Q', // bare key
      'Alt+Shift+Q', // foreign modifier family
      'Ctrl+Shift', // missing key
      '',
      'junk',
    ]) {
      expect(chordToAccelerator(junk), junk).toBeNull()
    }
  })
})
