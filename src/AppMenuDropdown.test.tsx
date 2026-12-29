// AppMenuDropdown — component suite (v2.3.0, story #83; PO rebuild round 1).
//
// The Windows/Linux ☰ dropdown is PRESENTATION + NAVIGATION over the same
// resolved map the macOS native bar builds from, in the Windows-menubar
// model: the opened panel lists ONLY the categories (File / Edit / View /
// Help), and clicking one opens a flyout TO THE RIGHT with that section's
// items — icon + label + right-aligned binding, live checkmarks through
// `checkedOf`, nested submenus as their own flyouts one level further.
// Esc closes gradually (nested → section → menu); a pointerdown outside
// closes; ArrowUp/Down walk the visible level, Enter/ArrowRight open a
// category, ArrowLeft backs out. EXECUTION is the parent's onExecute —
// asserted here as the dispatch boundary, never the behavior behind it.
//
// Assumptions pinned:
//  - the category panel mirrors menuSectionsFor('other') — the map's four
//    sections, in the map's order;
//  - action rows carry the binding column (formatChordDisplay plain
//    strings); menu-action rows carry the check column only when
//    checkedOf marks them checkable (true → IconCheck, false → empty span,
//    undefined → no check column at all);
//  - a click executes the row's id (the value riding for parameterized
//    entries) and closes the menu;
//  - a stray 'role' row (the mac-only flavor) renders nothing on 'other'.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { AppMenuDropdown } from './AppMenuDropdown'
import { menuSectionsFor } from './appMenus'
import { DEFAULT_BINDINGS } from './actionRegistry'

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

function renderMenu(
  overrides: Partial<Parameters<typeof AppMenuDropdown>[0]> = {},
) {
  const onExecute = vi.fn()
  const onClose = vi.fn()
  const props = {
    closing: false,
    pos: { top: 8, left: 8 },
    sections: menuSectionsFor('other', SOURCES, DEFAULT_BINDINGS),
    onExecute,
    onClose,
    ...overrides,
  }
  render(<AppMenuDropdown {...props} />)
  return { onExecute, onClose, panel: () => screen.getByTestId('app-menu') }
}

const item = (name: RegExp): HTMLElement => screen.getByRole('menuitem', { name })

/// Open a category's flyout (the menubar model: the main panel holds only
/// category rows; the items live in the flyout that opens beside it).
/// Idempotent: a click on an ALREADY-open category toggles it closed, so
/// the helper only clicks when its flyout is not the one showing.
const openCategory = (sectionLabel: string): HTMLElement => {
  const cat = Array.from(document.querySelectorAll('.app-menu-cat')).find(
    (el) => el.querySelector('.app-menu-cat__label')?.textContent === sectionLabel,
  )
  if (cat == null) throw new Error(`no category ${sectionLabel}`)
  if (cat.getAttribute('aria-expanded') !== 'true') fireEvent.click(cat)
  const flyout = document.querySelector('.app-menu-flyout') as HTMLElement | null
  if (flyout == null) throw new Error(`no flyout for ${sectionLabel}`)
  return flyout
}

/// The item labels of ONE category's flyout.
const labelsUnder = (sectionLabel: string): string[] =>
  Array.from(openCategory(sectionLabel).querySelectorAll('.app-menu-item__label')).map(
    (el) => el.textContent ?? '',
  )

describe('AppMenuDropdown', () => {
  beforeEach(() => {
    // jsdom has no offsetTop — the flyouts anchor off the trigger rows; a
    // stub keeps the geometry harmless without asserting on it.
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get: () => 24,
    })
  })

  it('the panel lists ONLY the category rows — File, Edit, View, Help in the map order', () => {
    renderMenu()
    const cats = Array.from(document.querySelectorAll('.app-menu-cat__label')).map(
      (el) => el.textContent,
    )
    expect(cats).toEqual(['File', 'Edit', 'View', 'Help'])
    // No item rows in the MAIN panel — the map's actions live in flyouts.
    expect(document.querySelectorAll('.app-menu-item')).toHaveLength(0)
  })

  it('mirrors menuSectionsFor("other") — every resolved item in its category flyout, in order', () => {
    renderMenu()
    const sections = menuSectionsFor('other', SOURCES, DEFAULT_BINDINGS)
    for (const section of sections) {
      const expected = section.items
        .filter((i) => i.kind === 'action' || i.kind === 'menu-action' || i.kind === 'submenu')
        .map((i) => ('label' in i ? i.label : ''))
      expect(labelsUnder(section.label)).toEqual(expected)
    }
    // The rendered half of the #84 completeness story: the app's sections
    // all resolve with their registry labels.
    expect(labelsUnder('File')).toContain('New workspace')
    expect(labelsUnder('Help')).toEqual(['Website', 'GitHub repository', 'Changelog'])
  })

  it('renders separators from the map inside the category flyout', () => {
    renderMenu()
    const flyout = openCategory('File')
    expect(flyout.querySelectorAll('.menu-separator').length).toBeGreaterThanOrEqual(2)
  })

  it('shows the binding column for rebindable actions — plain strings, effective bindings', () => {
    renderMenu()
    // The accessible name carries the row's whole text — label + binding —
    // so the regexes match the label prefix, not the exact full name.
    openCategory('File')
    const newWorkspace = item(/^new workspace/i)
    expect(newWorkspace.querySelector('.app-menu-item__binding')?.textContent).toBe(
      DEFAULT_BINDINGS['new-workspace'],
    )
    openCategory('View')
    const openSettings = item(/^open settings/i)
    expect(openSettings.querySelector('.app-menu-item__binding')?.textContent).toBe('Meta+,')
  })

  it('a click executes the row id and closes the menu', () => {
    const { onExecute, onClose } = renderMenu()
    openCategory('File')
    fireEvent.click(item(/^new workspace/i))
    expect(onExecute).toHaveBeenCalledTimes(1)
    expect(onExecute).toHaveBeenCalledWith('new-workspace')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a parameterized row executes with its value (a Help link, a placement pick)', () => {
    const { onExecute } = renderMenu({
      checkedOf: (id, value) => (id === 'agents-view-placement' ? value === 'docked' : undefined),
    })
    openCategory('Help')
    fireEvent.click(item(/^website/i))
    expect(onExecute).toHaveBeenCalledWith('open-website', 'https://umux.pages.dev')
    // The placement trio lives in the View flyout's NESTED flyout — open it
    // first. The entries are value-differentiated (off / docked / separate,
    // the map's order), so the pick rides the value, not a unique label.
    openCategory('View')
    fireEvent.click(item(/^agents view placement/i))
    const entries = Array.from(
      document.querySelectorAll('.app-menu-flyout.is-nested .app-menu-item'),
    ) as HTMLElement[]
    expect(entries).toHaveLength(3)
    fireEvent.click(entries[1])
    expect(onExecute).toHaveBeenCalledWith('agents-view-placement', 'docked')
  })

  describe('checkmarks track the live settings through checkedOf', () => {
    const checkedOf = (id: string, value?: string): boolean | undefined => {
      if (id === 'toggle-tab-branch') return true
      if (id === 'toggle-tab-folders') return false
      if (id === 'agents-view-placement') return value === 'docked'
      return undefined
    }

    it('a checked toggle carries the check icon; an unchecked one an empty column', () => {
      renderMenu({ checkedOf })
      openCategory('View')
      const branch = item(/^show git branches on tabs$/i)
      expect(branch.querySelector('.app-menu-item__check svg')).not.toBeNull()
      const folders = item(/^show folder lines on tabs$/i)
      expect(folders.querySelector('.app-menu-item__check')).not.toBeNull()
      expect(folders.querySelector('.app-menu-item__check svg')).toBeNull()
    })

    it('the placement value picks which submenu entry carries the check', () => {
      renderMenu({ checkedOf })
      // The trio lives in the View flyout's NESTED flyout — open it first.
      // Exactly ONE of the three value-differentiated entries (the 'docked'
      // one, second in the map's order) carries the check.
      openCategory('View')
      fireEvent.click(item(/^agents view placement/i))
      const entries = Array.from(
        document.querySelectorAll('.app-menu-flyout.is-nested .app-menu-item'),
      ) as HTMLElement[]
      const checked = entries.filter(
        (el) => el.querySelector('.app-menu-item__check svg') != null,
      )
      expect(checked).toHaveLength(1)
      expect(checked[0]).toBe(entries[1])
    })

    it('a non-checkable row has no check column at all', () => {
      renderMenu({ checkedOf })
      // terminal-copy is a plain menu-action — checkedOf returns undefined.
      openCategory('Edit')
      const copy = item(/^copy$/i)
      expect(copy.querySelector('.app-menu-item__check')).toBeNull()
    })
  })

  describe('submenus open as nested flyouts', () => {
    it('clicking the picker row opens the nested flyout with the injected shells', () => {
      const { onExecute, onClose } = renderMenu()
      openCategory('File')
      const picker = item(/^new tab in shell$/i)
      expect(picker.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(picker)

      const nested = document.querySelector('.app-menu-flyout.is-nested')
      expect(nested).not.toBeNull()
      expect(picker.getAttribute('aria-expanded')).toBe('true')
      const flyLabels = Array.from(
        nested!.querySelectorAll('.app-menu-item__label'),
      ).map((el) => el.textContent)
      expect(flyLabels).toEqual(['Bash', 'Zsh'])
      expect(onExecute).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()

      // A shell pick executes with the spawn value and closes the MENU.
      fireEvent.click(screen.getByRole('menuitem', { name: 'Zsh' }))
      expect(onExecute).toHaveBeenCalledWith('new-tab-in-shell', '/usr/bin/zsh')
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('clicking an open nested-flyout trigger toggles it closed (the section flyout stays)', () => {
      renderMenu()
      openCategory('File')
      const picker = item(/^new tab in shell$/i)
      fireEvent.click(picker)
      expect(document.querySelector('.app-menu-flyout.is-nested')).not.toBeNull()
      fireEvent.click(picker)
      expect(document.querySelector('.app-menu-flyout.is-nested')).toBeNull()
      expect(document.querySelector('.app-menu-flyout')).not.toBeNull()
    })
  })

  describe('dismissal', () => {
    it('Esc closes the levels gradually: nested, then the section flyout, then the menu', () => {
      const { onClose } = renderMenu()
      openCategory('File')
      fireEvent.click(item(/^new tab in shell$/i))
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(document.querySelector('.app-menu-flyout.is-nested')).toBeNull()
      expect(document.querySelector('.app-menu-flyout')).not.toBeNull()
      expect(onClose).not.toHaveBeenCalled()

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(document.querySelector('.app-menu-flyout')).toBeNull()
      expect(onClose).not.toHaveBeenCalled()

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('Esc with no flyout closes the menu directly', () => {
      const { onClose } = renderMenu()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('a pointerdown outside closes; a pointerdown inside does not', () => {
      const { onClose, panel } = renderMenu()
      fireEvent.pointerDown(document.body)
      expect(onClose).toHaveBeenCalledTimes(1)
      // Still mounted (onClose is the parent's spy) — an inside press is
      // item traffic, never a dismissal.
      fireEvent.pointerDown(panel())
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('the anchor is excluded — its pointerdown is the toggle gesture', () => {
      const anchor = document.createElement('div')
      document.body.appendChild(anchor)
      const { onClose } = renderMenu({ anchorRef: { current: anchor } })
      fireEvent.pointerDown(anchor)
      expect(onClose).not.toHaveBeenCalled()
      anchor.remove()
    })

    it('plain typing closes nothing and suppresses nothing', () => {
      const { onClose, panel } = renderMenu()
      fireEvent.keyDown(window, { key: 'd', ctrlKey: false, shiftKey: false })
      fireEvent.keyDown(panel(), { key: 'q' })
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  describe('keyboard navigation', () => {
    const categories = (panel: HTMLElement): HTMLButtonElement[] =>
      Array.from(panel.querySelectorAll<HTMLButtonElement>('.app-menu-cat:enabled'))
    const flyoutRows = (flyout: HTMLElement): HTMLButtonElement[] =>
      Array.from(flyout.querySelectorAll<HTMLButtonElement>('.app-menu-item:enabled'))

    it('ArrowDown walks the CATEGORY rows; Enter opens the focused category into its flyout', () => {
      const { panel } = renderMenu()
      fireEvent.keyDown(panel(), { key: 'ArrowDown' })
      const cats = categories(panel())
      expect(document.activeElement).toBe(cats[0])
      fireEvent.keyDown(panel(), { key: 'ArrowDown' })
      expect(document.activeElement).toBe(cats[1])
      // Enter on the focused category opens its flyout and leads focus into
      // the first row (the menubar keyboard model).
      fireEvent.keyDown(panel(), { key: 'Enter' })
      const flyout = document.querySelector('.app-menu-flyout') as HTMLElement
      expect(flyout).not.toBeNull()
      const rows = flyoutRows(flyout)
      expect(rows.length).toBeGreaterThan(0)
    })

    it('ArrowUp from nowhere lands on the LAST category, wrapping both ways', () => {
      renderMenu()
      const panel = screen.getByTestId('app-menu')
      fireEvent.keyDown(panel, { key: 'ArrowUp' })
      const cats = categories(panel)
      expect(document.activeElement).toBe(cats[cats.length - 1])
      // And ArrowDown wraps back to the first.
      fireEvent.keyDown(panel, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(cats[0])
    })

    it('with a category flyout open, the arrows walk the FLYOUT rows', () => {
      renderMenu()
      const flyout = openCategory('File')
      fireEvent.keyDown(flyout, { key: 'ArrowDown' })
      const rows = flyoutRows(flyout)
      expect(document.activeElement).toBe(rows[0])
    })
  })

  it('renders a stray mac-only role row as NOTHING (the other flavor never has roles)', () => {
    const sections = [
      {
        id: 'edit',
        label: 'Edit',
        items: [
          { kind: 'role' as const, role: 'Undo' as const },
          { kind: 'separator' as const },
        ],
      },
    ]
    render(
      <AppMenuDropdown
        closing={false}
        pos={{ top: 8, left: 8 }}
        sections={sections}
        onExecute={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    const flyout = openCategory('Edit')
    expect(flyout.querySelectorAll('.app-menu-item').length).toBe(0)
    expect(flyout.querySelectorAll('.menu-separator').length).toBe(1)
  })

  it('the closing prop plays the exit class (the parent-held popPresence pair)', () => {
    renderMenu({ closing: true })
    expect(screen.getByTestId('app-menu').className).toContain('is-closing')
  })
})
