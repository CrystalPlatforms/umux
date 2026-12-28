// CommandPaletteDialog — the command palette overlay (v2.2.0, issue #175;
// story #58).
//
// FILE NAME NOTE: the plan named this file `CommandPalette.tsx`, but the
// pure filter below it is `commandPalette.ts` — and on Windows (the PO's
// machine) tsc treats both as the same project file differing only in
// casing (TS1261). The component takes the house Dialog suffix
// (SettingsDialog / ImportWizardDialog precedent); the pure module keeps
// the plan's `commandPalette.ts` name and its `commandPalette.test.ts`.
//
// A centered overlay in the window's top third (the VS Code instinct),
// rendered by WorkspaceShell while the palette state is open — the same
// parent-held popPresence mount-through-exit pattern as the Settings
// dialog (`closing` rides the .is-closing classes). Executing an action
// goes through the shell's dispatchShortcut (prop seam), so the palette is
// a launcher for the keyboard path's exact semantics — no-op actions stay
// no-ops, no error surfaces of its own (plan decision 8).
//
// House conventions, all of them: tokens only (--bg-elevated surface,
// --accent selection, --bg-input field), spring press on the rows,
// Tabler named imports, the reduced-motion media query neutralizing the
// enter/exit movement. The input is autofocused, so the global shortcut
// listener self-suppresses while typing (activeTagOf INPUT — #40's
// xterm-helper-textarea exemption does not apply here, and that is the
// point: the palette owns its keys through its own onKeyDown).
//
// Keyboard: ArrowUp/Down move the selection (wraparound), Enter executes
// + closes, Esc closes, click executes + closes, a press on the scrim
// closes. Empty results say so ("No matching actions").

import { useEffect, useMemo, useRef, useState } from 'react'
import { IconSearch } from '@tabler/icons-react'
import {
  formatChordDisplay,
  type ActionId,
} from './actionRegistry'
import { filterCommands } from './commandPalette'
import { isMacosPlatform } from './importWizard'

export function CommandPaletteDialog({
  closing,
  bindings,
  onExecute,
  onClose,
}: {
  // The parent's popPresence exit window: true while the overlay plays its
  // .is-closing animation before the parent unmounts it.
  closing: boolean
  // The EFFECTIVE binding table (registry defaults + the settings
  // overrides) — the palette only READS bindings; conflicts are the
  // editor's business (plan decision 5). A row whose chord is empty/absent
  // renders without the chip (the model allows chord-less actions).
  bindings: Record<ActionId, string>
  // The dispatch seam: the shell runs dispatchShortcut(id) (the keyboard
  // path's semantics) and closes the palette.
  onExecute: (id: ActionId) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const entries = useMemo(() => filterCommands(query), [query])
  const mac = isMacosPlatform()
  // The selection follows the list as it shrinks under the query (clamp,
  // never out of range).
  const selIndex = entries.length === 0 ? 0 : Math.min(sel, entries.length - 1)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // The highlighted row stays in view while the arrows move it.
  useEffect(() => {
    const row = listRef.current?.children[selIndex] as HTMLElement | undefined
    row?.scrollIntoView({ block: 'nearest' })
  }, [selIndex])

  const move = (dir: 1 | -1) => {
    if (entries.length === 0) return
    setSel((selIndex + dir + entries.length) % entries.length)
  }

  // ONE handler on the card: every key the palette owns (arrows, Enter,
  // Esc) bubbles here from the input AND the rows. Enter's preventDefault
  // also stops a focused row's native click, so an Enter can never execute
  // twice.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (entries.length > 0) onExecute(entries[selIndex].id)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
  }

  const placeholder = `Search actions… (${formatChordDisplay(
    bindings['open-command-palette'] ?? 'Ctrl+Shift+P',
    mac,
  )})`

  return (
    <div
      className={`command-palette-overlay${closing ? ' is-closing' : ''}`}
      data-testid="command-palette"
      // A press on the scrim (the overlay itself, not anything in the
      // card) closes — the outside-click dismissal.
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={`command-palette${closing ? ' is-closing' : ''}`}
        role="dialog"
        aria-label="Command palette"
        onKeyDown={onKeyDown}
      >
        <div className="command-palette-field">
          <span className="command-palette-search-icon" aria-hidden="true">
            <IconSearch />
          </span>
          <input
            ref={inputRef}
            className="command-palette-input"
            data-testid="command-palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-label="Search actions"
            placeholder={placeholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {entries.length === 0 ? (
          <p className="command-palette-empty" data-testid="command-palette-empty">
            No matching actions
          </p>
        ) : (
          <ul
            id="command-palette-list"
            ref={listRef}
            className="command-palette-list"
            role="listbox"
            aria-label="Actions"
          >
            {entries.map((entry, i) => {
              const chord = bindings[entry.id]
              return (
                <li key={entry.id} className="command-palette-item">
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === selIndex}
                    className={`command-palette-row${i === selIndex ? ' is-selected' : ''}`}
                    data-testid={`command-palette-row-${entry.id}`}
                    // Hover moves the highlight (the row the pointer is on
                    // is what Enter would run) without stealing keyboard
                    // focus from the input.
                    onPointerEnter={() => setSel(i)}
                    onClick={() => onExecute(entry.id)}
                  >
                    <span className="command-palette-icon" aria-hidden="true">
                      <entry.icon />
                    </span>
                    <span className="command-palette-label">{entry.label}</span>
                    {chord !== '' && chord != null && (
                      <kbd className="command-palette-chord">{formatChordDisplay(chord, mac)}</kbd>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
