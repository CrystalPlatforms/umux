// appMenuBar — unit suite (v2.3.0, story #82).
//
// The macOS native menu bar builder is a THIN surface over the pure map:
// menuSectionsFor('mac', …) → the JS Menu API, accelerators from the
// EFFECTIVE bindings through chordToAccelerator, clicks dispatched through
// the caller's onAction (the F2 seams). The builder executes nothing and
// the macOS gate lives here TOO — on a non-mac UA nothing is constructed.
//
// The @tauri-apps/api/menu boundary is mocked with recording factories so
// the built tree stays walkable: every factory returns a plain object the
// test can inspect (kind, id, text, accelerator, action) without a Tauri
// runtime. Assumptions pinned here:
//  - the bar matches menuSectionsFor('mac') 1:1 — app submenu ('umux')
//    FIRST, then File / Edit / View / Help; Edit carries the predefined
//    roles (Undo…SelectAll) and never the terminal clipboard entries;
//  - accelerators: Ctrl stays Ctrl (Ctrl+Shift+N verbatim), the Meta+,
//    settings slot reads Cmd+Comma; menu-only items carry none;
//  - a click invokes the captured action → onAction(id[, value]) — the
//    value rides for the parameterized ids (a shell pick, a placement);
//  - re-invoking is a REBUILD: setAsAppMenu swaps wholesale and the
//    swapped-out bar is released (close());
//  - a non-mac UA (or a Tauri-less webview) constructs NOTHING.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Shared recording state — hoisted so the vi.mock factory can close over it.
const h = vi.hoisted(() => {
  const setAsAppMenu: Array<Record<string, unknown>> = []
  return {
    setAsAppMenu,
    released: [] as Array<Record<string, unknown>>,
    // What the NEXT setAsAppMenu returns as the previous bar (the rebuild
    // chain); consumed on each call.
    nextPrevious: null as unknown,
  }
})

vi.mock('@tauri-apps/api/menu', () => ({
  Menu: {
    new: async (opts: Record<string, unknown>) => ({
      __kind: 'menu',
      ...opts,
      setAsAppMenu: async () => {
        h.setAsAppMenu.push(opts)
        const prev = h.nextPrevious
        h.nextPrevious = null
        return prev
      },
    }),
  },
  MenuItem: {
    new: async (opts: Record<string, unknown>) => ({ __kind: 'item', ...opts }),
  },
  PredefinedMenuItem: {
    new: async (opts: Record<string, unknown>) => ({
      __kind: 'predefined',
      item: opts.item,
    }),
  },
  Submenu: {
    new: async (opts: Record<string, unknown>) => ({
      __kind: 'submenu',
      ...opts,
    }),
  },
}))

import { initAppMenuBar } from './appMenuBar'
import { menuSectionsFor, type MenuSectionView, type MenuItemView } from './appMenus'
import { DEFAULT_BINDINGS, effectiveBindings, type ActionId, type MenuActionId } from './actionRegistry'

const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const WIN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const originalUA = window.navigator.userAgent

function useUA(ua: string): void {
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true })
}

const SOURCES = {
  shells: [{ label: 'Bash', value: '/bin/bash' }],
  links: {
    website: 'https://umux.pages.dev',
    repo: 'https://github.com/CrystalPlatforms/umux',
    changelog: 'https://github.com/CrystalPlatforms/umux/releases',
  },
}

type Recorded = Record<string, unknown> & { __kind: string }

/// The bar's items as the last setAsAppMenu saw them.
function lastBar(): { items: Recorded[] } {
  expect(h.setAsAppMenu.length).toBeGreaterThan(0)
  return h.setAsAppMenu[h.setAsAppMenu.length - 1] as { items: Recorded[] }
}

const submenusOf = (items: readonly Recorded[]): Recorded[] =>
  items.filter((i) => i.__kind === 'submenu')

const itemById = (items: readonly Recorded[], id: string): Recorded | undefined =>
  items.find((i) => (i.id as string) === id)

describe('initAppMenuBar', () => {
  beforeEach(() => {
    h.setAsAppMenu.length = 0
    h.released.length = 0
    h.nextPrevious = null
  })

  afterEach(() => {
    Object.defineProperty(window.navigator, 'userAgent', {
      value: originalUA,
      configurable: true,
    })
  })

  it('is a NO-OP on a non-mac UA — nothing is constructed, nothing is set', async () => {
    useUA(WIN_UA)
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })
    expect(h.setAsAppMenu).toHaveLength(0)
  })

  it('builds the bar with the app submenu FIRST, then File / Edit / View / Help', async () => {
    useUA(MAC_UA)
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })

    const bar = lastBar()
    const subs = submenusOf(bar.items)
    expect(subs.map((s) => s.text)).toEqual(['umux', 'File', 'Edit', 'View', 'Help'])

    // The app submenu: About / Hide / Quit as predefined roles, separators
    // between the groups — the APP_MENU_SECTION shape, not a section view.
    const app = subs[0].items as Recorded[]
    expect(app.map((i) => i.__kind)).toEqual([
      'predefined', 'predefined', 'predefined', 'predefined', 'predefined', 'predefined', 'predefined',
    ])
    expect(app.map((i) => i.item)).toEqual([
      { About: null }, 'Separator', 'Hide', 'HideOthers', 'ShowAll', 'Separator', 'Quit',
    ])
  })

  it('matches menuSectionsFor("mac") 1:1 — every section, every item kind', async () => {
    useUA(MAC_UA)
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })

    const sections: ReadonlyArray<MenuSectionView> = menuSectionsFor('mac', SOURCES, DEFAULT_BINDINGS)
    const subs = submenusOf(lastBar().items).slice(1) // drop the app submenu

    expect(subs).toHaveLength(sections.length)
    subs.forEach((sub, si) => {
      const section = sections[si]
      expect(sub.text).toBe(section.label)
      const items = sub.items as Recorded[]
      expect(items).toHaveLength(section.items.length)
      items.forEach((item, ii) => {
        const view = section.items[ii] as MenuItemView
        switch (view.kind) {
          case 'action':
            expect(item.__kind).toBe('item')
            expect(item.id).toBe(`action:${view.id}`)
            expect(item.text).toBe(view.label)
            break
          case 'menu-action':
            expect(item.__kind).toBe('item')
            expect(item.id).toBe(`menu:${view.id}:${view.value ?? ''}`)
            expect(item.text).toBe(view.label)
            break
          case 'separator':
            expect(item.__kind).toBe('predefined')
            expect(item.item).toBe('Separator')
            break
          case 'role':
            expect(item.__kind).toBe('predefined')
            break
          case 'submenu':
            expect(item.__kind).toBe('submenu')
            expect(item.text).toBe(view.label)
            break
        }
      })
    })
  })

  it("mac's Edit section carries the predefined roles and NO terminal clipboard items", async () => {
    useUA(MAC_UA)
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })

    const edit = submenusOf(lastBar().items).find((s) => s.text === 'Edit')
    const items = (edit?.items as Recorded[]) ?? []
    expect(items.map((i) => i.item)).toEqual([
      'Undo', 'Redo', 'Separator', 'Cut', 'Copy', 'Paste', 'Separator', 'SelectAll', 'Separator',
    ])
    // No menu-action ids anywhere in Edit — terminal-copy/paste are the ☰'s.
    const ids = items.map((i) => (i.id as string) ?? '')
    expect(ids.join(' ')).not.toContain('terminal-copy')
    expect(ids.join(' ')).not.toContain('terminal-paste')
  })

  it('accelerators come from the EFFECTIVE bindings — Ctrl stays Ctrl, Meta+, reads Cmd+Comma', async () => {
    useUA(MAC_UA)
    const overrides = { 'split-vertical': 'Ctrl+Shift+Q' }
    await initAppMenuBar({
      sources: SOURCES,
      bindings: effectiveBindings(overrides),
      onAction: vi.fn(),
    })

    const subs = submenusOf(lastBar().items)
    const file = subs.find((s) => s.text === 'File')?.items as Recorded[]
    expect(itemById(file, 'action:new-workspace')?.accelerator).toBe('Ctrl+Shift+N')
    expect(itemById(file, 'action:split-vertical')?.accelerator).toBe('Ctrl+Shift+Q')
    expect(itemById(file, 'action:split-horizontal')?.accelerator).toBe('Ctrl+Shift+H')

    const view = subs.find((s) => s.text === 'View')?.items as Recorded[]
    // The macOS preferences slot maps to the Cmd reading.
    expect(itemById(view, 'action:open-settings')?.accelerator).toBe('Cmd+Comma')
    // Menu-only items are NOT rebindable — no accelerator, ever.
    expect(itemById(view, 'menu:open-shortcut-editor:')).toBeDefined()
    expect(itemById(view, 'menu:open-shortcut-editor:')?.accelerator).toBeUndefined()
  })

  it('a click dispatches the item id (and the value for parameterized ids)', async () => {
    useUA(MAC_UA)
    const onAction = vi.fn()
    await initAppMenuBar({ sources: SOURCES, bindings: DEFAULT_BINDINGS, onAction })

    const subs = submenusOf(lastBar().items)
    const file = subs.find((s) => s.text === 'File')?.items as Recorded[]
    ;(itemById(file, 'action:new-workspace')?.action as () => void)()
    expect(onAction).toHaveBeenCalledWith('new-workspace')

    // The shell picker's resolved item carries its spawn value.
    const picker = file.find((i) => i.__kind === 'submenu') as Recorded
    const shellItem = (picker.items as Recorded[])[0]
    ;(shellItem.action as () => void)()
    expect(onAction).toHaveBeenCalledWith('new-tab-in-shell', '/bin/bash')

    // The placement trio dispatches with the picked value.
    const view = subs.find((s) => s.text === 'View')?.items as Recorded[]
    const placement = view.find((i) => i.__kind === 'submenu') as Recorded
    const docked = (placement.items as Recorded[]).find(
      (i) => (i.id as string) === 'menu:agents-view-placement:docked',
    )
    ;(docked?.action as () => void)()
    expect(onAction).toHaveBeenCalledWith('agents-view-placement', 'docked')

    // The Help links dispatch with their injected URL.
    const help = subs.find((s) => s.text === 'Help')?.items as Recorded[]
    ;(itemById(help, 'menu:open-website:https://umux.pages.dev')?.action as () => void)()
    expect(onAction).toHaveBeenCalledWith('open-website', 'https://umux.pages.dev')
  })

  it('REBUILDS wholesale — the swapped-out bar is released (close)', async () => {
    useUA(MAC_UA)
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })
    expect(h.setAsAppMenu).toHaveLength(1)

    // The first install replaced nothing — nothing to release.
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })
    expect(h.setAsAppMenu).toHaveLength(2)
    expect(h.released).toHaveLength(0)

    // A rebuild over an EXISTING bar receives it as `previous` and releases
    // it, so native menus never accumulate.
    h.nextPrevious = {
      close: vi.fn(async () => {
        h.released.push({})
      }),
    }
    await initAppMenuBar({
      sources: SOURCES,
      bindings: { ...DEFAULT_BINDINGS, 'new-tab': 'Ctrl+Shift+R' } as Record<ActionId, string>,
      onAction: vi.fn(),
    })
    expect(h.setAsAppMenu).toHaveLength(3)
    expect(h.released).toHaveLength(1)
    // The new bar carries the NEW binding — the rebind needs no restart.
    const file = submenusOf(lastBar().items).find((s) => s.text === 'File')?.items as Recorded[]
    expect(itemById(file, 'action:new-tab')?.accelerator).toBe('Ctrl+Shift+R')
  })

  it('builds the shell picker and Help links from the injected sources', async () => {
    useUA(MAC_UA)
    await initAppMenuBar({
      sources: SOURCES,
      bindings: DEFAULT_BINDINGS,
      onAction: vi.fn(),
    })

    const subs = submenusOf(lastBar().items)
    const file = subs.find((s) => s.text === 'File')?.items as Recorded[]
    const picker = file.find((i) => i.__kind === 'submenu') as Recorded
    expect(picker.text).toBe('New tab in shell')
    const shellItems = picker.items as Recorded[]
    expect(shellItems).toHaveLength(1)
    expect(shellItems[0].id).toBe('menu:new-tab-in-shell:/bin/bash')
    expect(shellItems[0].text).toBe('Bash')

    const help = subs.find((s) => s.text === 'Help')?.items as Recorded[]
    expect(itemById(help, 'menu:open-repo:https://github.com/CrystalPlatforms/umux')).toBeDefined()
    expect(
      itemById(help, 'menu:open-changelog:https://github.com/CrystalPlatforms/umux/releases'),
    ).toBeDefined()
  })

  it('onAction receives plain ids — the builder never executes anything itself', async () => {
    useUA(MAC_UA)
    const onAction = vi.fn<(id: ActionId | MenuActionId, value?: string) => void>()
    await initAppMenuBar({ sources: SOURCES, bindings: DEFAULT_BINDINGS, onAction })
    expect(onAction).not.toHaveBeenCalled()
  })
})
