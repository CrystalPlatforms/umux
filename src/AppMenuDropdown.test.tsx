// AppMenuDropdown — component suite (v2.3.0, story #83).
//
// The Windows/Linux ☰ dropdown is PRESENTATION + NAVIGATION over the same
// resolved map the macOS native bar builds from: sections as groups with
// headers, items with icon + label + right-aligned binding, live checkmarks
// through `checkedOf`, submenus as flyouts, Esc/outside-click close,
// ArrowUp/Down + Enter keyboard navigation. EXECUTION is the parent's
// onExecute — asserted here as the dispatch boundary, never the behavior
// behind it.
//
// Assumptions pinned:
//  - the rendered tree mirrors menuSectionsFor('other') — every resolved
//    item appears under its section header, in the map's order;
//  - action rows carry the binding column (formatChordDisplay plain
//    strings); menu-action rows carry the check column only when
//    checkedOf marks them checkable (true → IconCheck, false → empty span,
//    undefined → no check column at all);
//  - a click executes the row's id (the value riding for parameterized
//    entries) and closes the menu;
//  - Esc closes the open FLYOUT first, the menu second; a pointerdown
//    outside closes; the anchor's own pointerdown is the toggle gesture,
//    never a dismissal;
//  - ArrowDown/ArrowUp cycle the focusable rows (from either end) — the
//    focused row is a real button, so Enter runs it natively;
//  - plain typing is untouched (no suppression, no close);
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
    sections: menuSectionsFor('other', SOURCES, DEFAULT_BINDINGS),
    onExecute,
    onClose,
    ...overrides,
  }
  render(<AppMenuDropdown {...props} />)
  return { onExecute, onClose, panel: () => screen.getByTestId('app-menu') }
}

const item = (name: RegExp): HTMLElement => screen.getByRole('menuitem', { name })

/// The item labels of ONE section (the first render's DOM).
const labelsUnder = (sectionLabel: string): string[] => {
  const section = Array.from(document.querySelectorAll('.app-menu-section')).find(
    (el) => el.querySelector('.app-menu-section-label')?.textContent === sectionLabel,
  )
  if (section == null) throw new Error(`no section ${sectionLabel}`)
  return Array.from(section.querySelectorAll('.app-menu-item__label')).map(
    (el) => el.textContent ?? '',
  )
}

describe('AppMenuDropdown', () => {
  beforeEach(() => {
    // jsdom has no offsetTop — the flyout anchors off the trigger row; a
    // stub keeps the geometry harmless without asserting on it.
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get: () => 24,
    })
  })

  it('renders the four section headers of the shared map', () => {
    renderMenu()
    const headers = Array.from(document.querySelectorAll('.app-menu-section-label')).map(
      (el) => el.textContent,
    )
    expect(headers).toEqual(['File', 'Edit', 'View', 'Help'])
  })

  it('mirrors menuSectionsFor("other") — every resolved item under its header, in order', () => {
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

  it('renders separators from the map inside the sections', () => {
    renderMenu()
    const file = Array.from(document.querySelectorAll('.app-menu-section')).find(
      (el) => el.querySelector('.app-menu-section-label')?.textContent === 'File',
    )
    expect(file?.querySelectorAll('.menu-separator').length).toBeGreaterThanOrEqual(2)
  })

  it('shows the binding column for rebindable actions — plain strings, effective bindings', () => {
    renderMenu()
    // The accessible name carries the row's whole text — label + binding —
    // so the regexes match the label prefix, not the exact full name.
    const newWorkspace = item(/^new workspace/i)
    expect(newWorkspace.querySelector('.app-menu-item__binding')?.textContent).toBe(
      DEFAULT_BINDINGS['new-workspace'],
    )
    const openSettings = item(/^open settings/i)
    expect(openSettings.querySelector('.app-menu-item__binding')?.textContent).toBe('Meta+,')
  })

  it('a click executes the row id and closes the menu', () => {
    const { onExecute, onClose } = renderMenu()
    fireEvent.click(item(/^new workspace/i))
    expect(onExecute).toHaveBeenCalledTimes(1)
    expect(onExecute).toHaveBeenCalledWith('new-workspace')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a parameterized row executes with its value (a Help link, a placement pick)', () => {
    const { onExecute } = renderMenu({
      checkedOf: (id, value) => (id === 'agents-view-placement' ? value === 'docked' : undefined),
    })
    fireEvent.click(item(/^website/i))
    expect(onExecute).toHaveBeenCalledWith('open-website', 'https://umux.pages.dev')
    // The placement trio lives in the flyout — open it first. The entries
    // are value-differentiated (off / docked / separate, the map's order),
    // so the pick rides the value, not a unique label.
    fireEvent.click(item(/^agents view placement/i))
    const entries = Array.from(
      document.querySelectorAll('.app-menu-flyout .app-menu-item'),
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
      const branch = item(/^show git branches on tabs$/i)
      expect(branch.querySelector('.app-menu-item__check svg')).not.toBeNull()
      const folders = item(/^show folder lines on tabs$/i)
      expect(folders.querySelector('.app-menu-item__check')).not.toBeNull()
      expect(folders.querySelector('.app-menu-item__check svg')).toBeNull()
    })

    it('the placement value picks which submenu entry carries the check', () => {
      renderMenu({ checkedOf })
      // The trio lives in the flyout — open it first. Exactly ONE of the
      // three value-differentiated entries (the 'docked' one, second in the
      // map's order) carries the check.
      fireEvent.click(item(/^agents view placement/i))
      const entries = Array.from(
        document.querySelectorAll('.app-menu-flyout .app-menu-item'),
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
      const copy = item(/^copy$/i)
      expect(copy.querySelector('.app-menu-item__check')).toBeNull()
    })
  })

  describe('submenus open as flyouts', () => {
    it('clicking the picker row opens the flyout with the injected shells', () => {
      const { onExecute, onClose } = renderMenu()
      const picker = item(/^new tab in shell$/i)
      expect(picker.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(picker)

      const flyout = document.querySelector('.app-menu-flyout')
      expect(flyout).not.toBeNull()
      expect(picker.getAttribute('aria-expanded')).toBe('true')
      const flyLabels = Array.from(
        flyout!.querySelectorAll('.app-menu-item__label'),
      ).map((el) => el.textContent)
      expect(flyLabels).toEqual(['Bash', 'Zsh'])
      expect(onExecute).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()

      // A shell pick executes with the spawn value and closes the MENU.
      fireEvent.click(screen.getByRole('menuitem', { name: 'Zsh' }))
      expect(onExecute).toHaveBeenCalledWith('new-tab-in-shell', '/usr/bin/zsh')
      expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('clicking an open flyout trigger toggles it closed', () => {
      renderMenu()
      const picker = item(/^new tab in shell$/i)
      fireEvent.click(picker)
      expect(document.querySelector('.app-menu-flyout')).not.toBeNull()
      fireEvent.click(picker)
      expect(document.querySelector('.app-menu-flyout')).toBeNull()
    })
  })

  describe('dismissal', () => {
    it('Esc closes the open flyout first and the menu second', () => {
      const { onClose } = renderMenu()
      fireEvent.click(item(/^new tab in shell$/i))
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
    const focusableRows = (panel: HTMLElement): HTMLButtonElement[] =>
      Array.from(panel.querySelectorAll<HTMLButtonElement>('.app-menu-item:enabled'))

    it('ArrowDown walks the rows from the top; the focused row is a real button', () => {
      const { onExecute, panel } = renderMenu()
      fireEvent.keyDown(panel(), { key: 'ArrowDown' })
      const rows = focusableRows(panel())
      expect(document.activeElement).toBe(rows[0])
      fireEvent.keyDown(panel(), { key: 'ArrowDown' })
      expect(document.activeElement).toBe(rows[1])
      // Enter needs no handler — the focused row IS a button, so the
      // browser's activation runs its click (simulated here the way the
      // browser delivers it).
      expect(document.activeElement).toBeInstanceOf(HTMLButtonElement)
      fireEvent.click(document.activeElement as HTMLElement)
      expect(onExecute).toHaveBeenCalledTimes(1)
    })

    it('ArrowUp from nowhere lands on the LAST row, wrapping both ways', () => {
      renderMenu()
      const panel = screen.getByTestId('app-menu')
      fireEvent.keyDown(panel, { key: 'ArrowUp' })
      const rows = focusableRows(panel)
      expect(document.activeElement).toBe(rows[rows.length - 1])
      // And ArrowDown wraps back to the first.
      fireEvent.keyDown(panel, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(rows[0])
    })

    it('with the flyout open, the arrows walk the FLYOUT rows', () => {
      renderMenu()
      fireEvent.click(item(/^new tab in shell$/i))
      const flyout = document.querySelector('.app-menu-flyout') as HTMLElement
      fireEvent.keyDown(flyout, { key: 'ArrowDown' })
      const rows = focusableRows(flyout)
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
        sections={sections}
        onExecute={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    const edit = Array.from(document.querySelectorAll('.app-menu-section')).find(
      (el) => el.querySelector('.app-menu-section-label')?.textContent === 'Edit',
    )
    expect(edit?.querySelectorAll('.app-menu-item').length).toBe(0)
    expect(edit?.querySelectorAll('.menu-separator').length).toBe(1)
  })

  it('the closing prop plays the exit class (the parent-held popPresence pair)', () => {
    renderMenu({ closing: true })
    expect(screen.getByTestId('app-menu').className).toContain('is-closing')
  })
})
