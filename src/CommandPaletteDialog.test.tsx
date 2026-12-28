// CommandPaletteDialog — the command palette overlay (v2.2.0, #175).
//
// Tests behavior through the component's public interface (props + DOM):
// { closing, bindings, onExecute, onClose }. The palette is a pure LAUNCHER
// for the keyboard path's semantics — it reads the effective bindings,
// executes through the dispatch seam (onExecute) and lets the SHELL close
// it (the component calls onClose only for Esc / scrim; Enter's close is
// the shell's, so the tests pin THAT split). Contracts pinned here:
//
//  - COMPLETENESS (the palette half of the PRD's check): every registry
//    action renders, in registry order, label + display chord.
//  - FILTER: typing filters live; no results → "No matching actions";
//    Enter on an empty list is a guarded no-op.
//  - KEYBOARD: input autofocused (the global listener self-suppresses),
//    ArrowUp/Down move the selection with WRAPAROUND, Enter executes the
//    selected row, Esc closes; a chord-less action (empty binding) renders
//    without the chip (the model allows it).
//  - POINTER: a row click executes; a press on the SCRIM closes (a press
//    inside the card does not); hover moves the highlight.
//  - POPPRESENCE: closing=true rides the .is-closing classes on BOTH the
//    overlay and the card (the parent-held exit window).
//  - CONVENTIONS (source assertions, the apple-design pattern): the rows
//    compress on :active via the shared press tokens; the palette reads
//    ONLY the bg/accent custom properties; reduced-motion kills the
//    palette's and the capture's enter/exit movement while popPresence
//    keeps its timed release.

import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { render, fireEvent, screen, within } from '@testing-library/react'
import { CommandPaletteDialog } from './CommandPaletteDialog'
import { DEFAULT_BINDINGS, REGISTRY } from './actionRegistry'

// (scrollIntoView is stubbed globally in setupTests.ts — jsdom does not
// implement it and the palette's keep-in-view effect would throw.)

const renderPalette = (
  overrides: Partial<Parameters<typeof CommandPaletteDialog>[0]> = {},
) => {
  const onExecute = vi.fn()
  const onClose = vi.fn()
  const view = render(
    <CommandPaletteDialog
      closing={false}
      bindings={DEFAULT_BINDINGS}
      onExecute={onExecute}
      onClose={onClose}
      {...overrides}
    />,
  )
  return { ...view, onExecute, onClose }
}

// The card is the dialog element that owns the palette's keys.
const card = () => screen.getByRole('dialog', { name: 'Command palette' })
const row = (id: string) => screen.getByTestId(`command-palette-row-${id}`)
const selectedRows = () =>
  screen
    .getAllByRole('option')
    .filter((el) => el.getAttribute('aria-selected') === 'true')

describe('CommandPaletteDialog: rendering', () => {
  it('lists EVERY registry action (the completeness check), in registry order', () => {
    renderPalette()
    const rows = screen.getAllByRole('option')
    expect(rows).toHaveLength(REGISTRY.length)
    // DOM order mirrors the registry order.
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(
      REGISTRY.map((e) => `command-palette-row-${e.id}`),
    )
    for (const entry of REGISTRY) {
      expect(row(entry.id).textContent).toContain(entry.label)
    }
  })

  it('shows each action chord from the EFFECTIVE bindings (the display form)', () => {
    renderPalette({
      bindings: { ...DEFAULT_BINDINGS, 'split-vertical': 'Ctrl+Shift+Q' },
    })
    expect(within(row('split-vertical')).getByText('Ctrl+Shift+Q')).toBeTruthy()
    expect(within(row('new-workspace')).getByText('Ctrl+Shift+N')).toBeTruthy()
    expect(within(row('open-settings')).getByText('Meta+,')).toBeTruthy()
  })

  it('a chord-less action renders without the chip (the model allows it)', () => {
    renderPalette({ bindings: { ...DEFAULT_BINDINGS, 'open-settings': '' } })
    expect(row('open-settings').querySelector('kbd')).toBeNull()
    // The others keep theirs.
    expect(row('new-tab').querySelector('kbd')).not.toBeNull()
  })

  it('autofocuses the search input (the global listener self-suppresses)', () => {
    renderPalette()
    expect(document.activeElement).toBe(screen.getByTestId('command-palette-input'))
  })

  it('the placeholder names the convention with the palette chord', () => {
    renderPalette()
    const input = screen.getByTestId('command-palette-input') as HTMLInputElement
    expect(input.placeholder).toContain('Search actions')
    expect(input.placeholder).toContain('Ctrl+Shift+P')
  })

  it('closing=true rides the .is-closing classes on overlay and card', () => {
    renderPalette({ closing: true })
    const overlay = screen.getByTestId('command-palette')
    expect(overlay.className).toContain('is-closing')
    expect(card().className).toContain('is-closing')
  })
})

describe('CommandPaletteDialog: filtering', () => {
  it('typing filters the rows live', () => {
    renderPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'split' },
    })
    const rows = screen.getAllByRole('option')
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'command-palette-row-split-horizontal',
      'command-palette-row-split-vertical',
    ])
  })

  it('a query matching nothing shows the empty state and no rows', () => {
    renderPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'zzzz' },
    })
    expect(screen.getByTestId('command-palette-empty').textContent).toBe(
      'No matching actions',
    )
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('the selection clamps when the list shrinks under the query', () => {
    renderPalette()
    // Walk the highlight deep into the list…
    for (let i = 0; i < 5; i++) fireEvent.keyDown(card(), { key: 'ArrowDown' })
    // …then shrink it below the highlight.
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'split' },
    })
    // The LAST row is highlighted, never an out-of-range one.
    const selected = selectedRows()
    expect(selected).toHaveLength(1)
    expect(selected[0].getAttribute('data-testid')).toBe(
      'command-palette-row-split-vertical',
    )
  })
})

describe('CommandPaletteDialog: keyboard', () => {
  it('Enter executes the selected action through the dispatch seam', () => {
    const { onExecute, onClose } = renderPalette()
    fireEvent.keyDown(card(), { key: 'Enter' })
    expect(onExecute).toHaveBeenCalledTimes(1)
    expect(onExecute).toHaveBeenCalledWith('new-workspace')
    // The SHELL closes the palette after dispatching — the component does
    // not (one execution semantics, the close is the parent's).
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Enter after typing executes the top ranked row', () => {
    const { onExecute } = renderPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'split' },
    })
    fireEvent.keyDown(card(), { key: 'Enter' })
    expect(onExecute).toHaveBeenCalledWith('split-horizontal')
  })

  it('Enter on an empty result list is a guarded no-op', () => {
    const { onExecute } = renderPalette()
    fireEvent.change(screen.getByTestId('command-palette-input'), {
      target: { value: 'zzzz' },
    })
    fireEvent.keyDown(card(), { key: 'Enter' })
    expect(onExecute).not.toHaveBeenCalled()
  })

  it('ArrowDown moves the selection; at the end it WRAPS to the top', () => {
    renderPalette()
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-new-workspace',
    )
    fireEvent.keyDown(card(), { key: 'ArrowDown' })
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-new-tab',
    )
    // Walk to the LAST row (nine more from index 1)…
    for (let i = 0; i < REGISTRY.length - 2; i++)
      fireEvent.keyDown(card(), { key: 'ArrowDown' })
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-open-settings',
    )
    // …then one more — wraparound to the first.
    fireEvent.keyDown(card(), { key: 'ArrowDown' })
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-new-workspace',
    )
  })

  it('ArrowUp moves back; from the top it WRAPS to the last row', () => {
    renderPalette()
    fireEvent.keyDown(card(), { key: 'ArrowUp' })
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-open-settings',
    )
    fireEvent.keyDown(card(), { key: 'ArrowDown' })
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-new-workspace',
    )
  })

  it('exactly one row is selected at any time', () => {
    renderPalette()
    fireEvent.keyDown(card(), { key: 'ArrowDown' })
    fireEvent.keyDown(card(), { key: 'ArrowUp' })
    fireEvent.keyDown(card(), { key: 'ArrowUp' })
    expect(selectedRows()).toHaveLength(1)
  })

  it('Escape closes without executing (the parent unmounts through popPresence)', () => {
    const { onClose, onExecute } = renderPalette()
    fireEvent.keyDown(card(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onExecute).not.toHaveBeenCalled()
  })
})

describe('CommandPaletteDialog: pointer', () => {
  it('a row click executes that action', () => {
    const { onExecute } = renderPalette()
    fireEvent.click(row('toggle-zoom'))
    expect(onExecute).toHaveBeenCalledTimes(1)
    expect(onExecute).toHaveBeenCalledWith('toggle-zoom')
  })

  it('a press on the SCRIM (the overlay itself) closes', () => {
    const { onClose } = renderPalette()
    fireEvent.pointerDown(screen.getByTestId('command-palette'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a press inside the card does NOT close (only the scrim does)', () => {
    const { onClose } = renderPalette()
    fireEvent.pointerDown(card())
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(screen.getByTestId('command-palette-input'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('hovering a row moves the highlight to it (Enter would run that row)', () => {
    const { onExecute } = renderPalette()
    fireEvent.pointerEnter(row('jump-to-unread'))
    expect(selectedRows()[0].getAttribute('data-testid')).toBe(
      'command-palette-row-jump-to-unread',
    )
    fireEvent.keyDown(card(), { key: 'Enter' })
    expect(onExecute).toHaveBeenCalledTimes(1)
    expect(onExecute).toHaveBeenCalledWith('jump-to-unread')
  })
})

// --- Conventions (source assertions, the apple-design pattern) ---------------
//
// The palette's stylesheet contract: press tokens on the rows, tokens only
// (bg/accent custom properties), and the reduced-motion block killing the
// enter/exit movement (popPresence's timed release still runs — pinned in
// popPresence.test.ts).

const here = path.dirname(fileURLToPath(import.meta.url))
const css = fs.readFileSync(path.join(here, 'app.css'), 'utf8')

/** The joined body of every @media (prefers-reduced-motion: reduce) block. */
function reducedMotionBlock(source: string): string {
  let out = ''
  let rest = source
  for (;;) {
    const start = rest.indexOf('@media (prefers-reduced-motion: reduce)')
    if (start === -1) break
    const open = rest.indexOf('{', start)
    let depth = 0
    let end = -1
    for (let i = open; i < rest.length; i++) {
      if (rest[i] === '{') depth++
      else if (rest[i] === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    out += rest.slice(open + 1, end) + '\n'
    rest = rest.slice(end + 1)
  }
  return out
}

describe('CommandPaletteDialog: app.css conventions', () => {
  it('the rows compress on :active via the shared press token', () => {
    const rule = css.match(/(?:^|\n)\s*\.command-palette-row:active\s*\{[^}]*\}/)?.[0]
    expect(rule).not.toBeNull()
    expect(rule).toMatch(/transform:\s*scale\(var\(--press-scale\)\)/)
  })

  it("the rows' press transition rides the spring token", () => {
    const rule = css.match(/(?:^|\n)\s*\.command-palette-row\s*\{[^}]*\}/)?.[0]
    expect(rule).not.toBeNull()
    expect(rule).toMatch(/transition:[^;]*transform[^;]*var\(--press-ease\)/)
  })

  it('the palette reads ONLY the bg/accent tokens (no hardcoded hex)', () => {
    // The palette's stylesheet section sits AFTER the reduced-motion block's
    // own `.command-palette-overlay` override — anchor on the LAST occurrence.
    const section = css.slice(
      css.lastIndexOf('.command-palette-overlay {'),
      css.indexOf('/* ---- Shortcut editor'),
    )
    const hex = section.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
    // The ONLY allowed literal is the scrim wash — an rgba() alpha overlay,
    // which design-tokens.test.ts exempts; hex must not appear at all.
    expect(hex).toEqual([])
    expect(section).toMatch(/background:\s*var\(--bg-elevated\)/)
    expect(section).toMatch(/background:\s*var\(--bg-input\)/)
    expect(section).toMatch(/var\(--accent-soft\)/)
    expect(section).toMatch(/var\(--accent\)/)
  })

  it('reduced-motion kills the palette movement (the surface just vanishes)', () => {
    const block = reducedMotionBlock(css)
    expect(block).toMatch(/\.command-palette-overlay\s*\{[^}]*animation:\s*none/)
    expect(block).toMatch(/\.command-palette\s*\{[^}]*animation:\s*none/)
    // The shared press neutralization covers the palette rows too.
    expect(block).toMatch(/--press-scale:\s*1;/)
  })

  it('reduced-motion kills the shortcut capture field movement (issue 176)', () => {
    const block = reducedMotionBlock(css)
    expect(block).toMatch(/\.shortcut-capture\s*\{[^}]*animation:\s*none/)
    expect(block).toMatch(/\.shortcut-capture\.is-closing\s*\{[^}]*animation:\s*none/)
  })

  it('the shortcut editor rows compress on :active and ride the spring too', () => {
    const active = css.match(/(?:^|\n)\s*\.shortcut-row:active\s*\{[^}]*\}/)?.[0]
    expect(active).not.toBeNull()
    expect(active).toMatch(/transform:\s*scale\(var\(--press-scale\)\)/)
    const base = css.match(/(?:^|\n)\s*\.shortcut-row\s*\{[^}]*\}/)?.[0]
    expect(base).toMatch(/transition:[^;]*transform[^;]*var\(--press-ease\)/)
  })
})
