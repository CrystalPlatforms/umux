// AppMenuDropdown — the Windows/Linux ☰ menu (v2.3.0, story #83).
//
// The second render surface over the SAME pure map the macOS native bar
// builds from (plan decision 2 — the sections come in already resolved by
// menuSectionsFor): sections as groups with headers, items with icon +
// label + right-aligned binding (formatChordDisplay, the plain-string
// flavor), checkmarks for the toggles and the placement, separators per
// the map, submenus as nested flyouts (the shell picker, the Agents View
// placement).
//
// Presentation + navigation only: EXECUTION is the parent's onExecute
// (F2's dispatch seams — dispatchShortcut for the 11 rebindable actions,
// dispatchMenuAction for the menu-only ids), never this component's. The
// checkmarks read LIVE settings through `checkedOf` at render time — flip
// the setting and the next render's check flips; no shadow copy.
//
// Conventions: the parent holds the popPresence hold (this component gets
// `closing` and renders the `.is-closing` exit), spring press on every
// item, tokens only (accent/bg — never hardcoded blues), Esc closes (the
// open flyout first), outside click closes (the anchor's own pointerdown
// is the toggle gesture, never a dismissal), ArrowUp/Down + Enter keyboard
// navigation. Typing stays exempt from the global shortcuts by the house
// capture-phase order (matchShortcut only fires on Ctrl+Shift chords, and
// plain typing never matches — nothing to suppress here).

import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { IconCheck, IconChevronRight } from '@tabler/icons-react'
import { formatChordDisplay, type ActionId, type MenuActionId } from './actionRegistry'
import type { MenuItemView, MenuSectionView } from './appMenus'

export function AppMenuDropdown({
  closing,
  sections,
  checkedOf,
  onExecute,
  onClose,
  anchorRef,
}: {
  closing: boolean
  sections: ReadonlyArray<MenuSectionView>
  // The live-settings reader behind the checkmarks: true/false marks the
  // item checkable (the toggles, the placement — the value picks which
  // entry carries the check), undefined marks it plain (no check column).
  checkedOf?: (id: string, value?: string) => boolean | undefined
  onExecute: (id: ActionId | MenuActionId, value?: string) => void
  onClose: () => void
  // The ☰ button's wrapper: pointerdowns inside it are the toggle's own
  // gesture, not an outside click.
  anchorRef?: RefObject<HTMLElement | null>
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const flyoutRef = useRef<HTMLDivElement>(null)
  // The open flyout: the submenu's rows and its vertical anchor (the
  // trigger row's offsetTop inside this panel).
  const [flyout, setFlyout] = useState<{
    items: readonly MenuItemView[]
    top: number
  } | null>(null)

  // Esc (flyout first, then the menu) and outside clicks. The anchor is
  // excluded — its pointerdown is the toggle's own gesture.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target
      if (!(t instanceof Node)) return
      if (anchorRef?.current?.contains(t)) return
      if (panelRef.current?.contains(t)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (flyout != null) setFlyout(null)
      else onClose()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [flyout, onClose, anchorRef])

  // Keyboard navigation: ArrowDown/ArrowUp cycle the focusable rows of the
  // OPEN panel (the flyout when it is open, the main list otherwise).
  // Enter needs no handler — the focused row is a real button.
  const moveFocus = (dir: 1 | -1) => {
    const container = flyout != null ? flyoutRef.current : panelRef.current
    if (container == null) return
    const rows = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.app-menu-item:enabled'),
    )
    if (rows.length === 0) return
    const current = rows.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      current === -1
        ? dir === 1
          ? 0
          : rows.length - 1
        : (current + dir + rows.length) % rows.length
    rows[next]?.focus()
  }

  const runItem = (item: MenuItemView & { kind: 'action' | 'menu-action' }) => {
    onClose()
    if (item.kind === 'action') onExecute(item.id)
    else onExecute(item.id, item.value)
  }

  const renderRow = (item: MenuItemView, key: string): ReactNode => {
    switch (item.kind) {
      case 'separator':
        return <div className="menu-separator" key={key} />
      case 'role':
        // The 'other' flavor never carries roles (menuSectionsFor filters
        // them out); a stray one renders nothing.
        return null
      case 'action': {
        const Icon = item.icon
        return (
          <button
            key={key}
            className="app-menu-item"
            role="menuitem"
            onClick={() => runItem(item)}
          >
            <span className="app-menu-item__icon">
              <Icon />
            </span>
            <span className="app-menu-item__label">{item.label}</span>
            {item.chord != null && (
              <span className="app-menu-item__binding">
                {formatChordDisplay(item.chord, false)}
              </span>
            )}
          </button>
        )
      }
      case 'menu-action': {
        const Icon = item.icon
        const checked = checkedOf?.(item.id, item.value)
        return (
          <button
            key={key}
            className="app-menu-item"
            role="menuitem"
            onClick={() => runItem(item)}
          >
            {checked !== undefined && (
              <span className="app-menu-item__check">
                {checked ? <IconCheck /> : null}
              </span>
            )}
            <span className="app-menu-item__icon">
              <Icon />
            </span>
            <span className="app-menu-item__label">{item.label}</span>
          </button>
        )
      }
      case 'submenu': {
        const isOpen =
          flyout != null &&
          flyout.items === item.items
        return (
          <button
            key={key}
            className="app-menu-item"
            role="menuitem"
            aria-haspopup="true"
            aria-expanded={isOpen}
            onClick={(e) => {
              e.stopPropagation()
              if (isOpen) {
                setFlyout(null)
                return
              }
              setFlyout({
                items: item.items,
                top: (e.currentTarget as HTMLElement).offsetTop,
              })
            }}
          >
            <span className="app-menu-item__icon" />
            <span className="app-menu-item__label">{item.label}</span>
            <span className="app-menu-item__binding">
              <IconChevronRight />
            </span>
          </button>
        )
      }
    }
  }

  return (
    <div
      className={`app-menu-dropdown${closing ? ' is-closing' : ''}`}
      ref={panelRef}
      role="menu"
      aria-label="Application menu"
      data-testid="app-menu"
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          moveFocus(1)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          moveFocus(-1)
        }
      }}
    >
      {sections.map((section) => (
        <div className="app-menu-section" key={section.id}>
          <div className="app-menu-section-label">{section.label}</div>
          {section.items.map((item, i) => renderRow(item, `${section.id}-${i}`))}
        </div>
      ))}
      {flyout != null && (
        <div
          className="app-menu-flyout"
          ref={flyoutRef}
          role="menu"
          style={{ top: flyout.top }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              e.stopPropagation()
              moveFocus(1)
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              e.stopPropagation()
              moveFocus(-1)
            }
          }}
        >
          {flyout.items.map((item, i) => renderRow(item, `fly-${i}`))}
        </div>
      )}
    </div>
  )
}
