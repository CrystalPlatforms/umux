// AppMenuDropdown — the Windows/Linux ☰ menu (v2.3.0, story #83; PO
// rebuild round 1: menubar-style).
//
// The second render surface over the SAME pure map the macOS native bar
// builds from (plan decision 2 — the sections come in already resolved by
// menuSectionsFor). The interaction model follows the Windows menubar
// convention the PO asked for:
//   - the opened panel lists ONLY the categories (File / Edit / View /
//     Help — the map's 'other' sections; the map's app submenu is macOS
//     native-role material and never renders here);
//   - clicking (or hovering over, once one is open — the menubar reflex) a
//     category opens a flyout PO PRAWEJ STRONIE with that section's items
//     (bindings right-aligned, live checkmarks, nested submenus as their
//     own flyouts one level further right);
//   - Esc closes gradually: nested flyout → section flyout → the menu;
//   - ArrowUp/Down walk the visible level (categories or flyout rows),
//     Enter/ArrowRight opens a category, ArrowLeft backs out one level.
//
// Presentation + navigation only: EXECUTION is the parent's onExecute
// (F2's dispatch seams — dispatchShortcut for the 11 rebindable actions,
// dispatchMenuAction for the menu-only ids), never this component's. The
// checkmarks read LIVE settings through `checkedOf` at render time.
//
// Positioning: the panel is FIXED at the coordinates the parent measured
// off the ☰ button — the sidebar clips its contents (`.sidebar` carries
// overflow: hidden for the collapse animation), so an absolute dropdown
// inside it would be cut at the sidebar's edge (the tab-shell-dropdown
// precedent: same clip, same fixed-position fix). The flyouts stay
// absolute INSIDE the fixed panel, which is their containing block.
//
// Conventions: the parent holds the popPresence hold (`closing` prop),
// spring press on every row, tokens only (accent/bg — never hardcoded
// blues), Esc/outside click close, reduced-motion neutralized in CSS.

import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { IconCheck, IconChevronRight } from '@tabler/icons-react'
import { formatChordDisplay, type ActionId, type MenuActionId } from './actionRegistry'
import type { MenuItemView, MenuSectionView } from './appMenus'

export function AppMenuDropdown({
  closing,
  pos,
  sections,
  checkedOf,
  onExecute,
  onClose,
  anchorRef,
}: {
  closing: boolean
  // Fixed-position anchor the parent measured off the ☰ button (see the
  // header note — the sidebar's overflow clipping forbids absolute).
  pos: { top: number; left: number }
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
  const sectionRef = useRef<HTMLDivElement>(null)
  const nestedRef = useRef<HTMLDivElement>(null)
  // The open category flyout (index + vertical anchor row) and, one level
  // deeper, the nested submenu flyout inside it.
  const [openSection, setOpenSection] = useState<{
    index: number
    section: MenuSectionView
    top: number
  } | null>(null)
  const [nested, setNested] = useState<{
    items: readonly MenuItemView[]
    top: number
  } | null>(null)

  // Esc (nested → section → menu) and outside clicks. The anchor is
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
      if (nested != null) setNested(null)
      else if (openSection != null) setOpenSection(null)
      else onClose()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [nested, openSection, onClose, anchorRef])

  // Keyboard navigation: ArrowUp/Down cycle the focusable rows of the
  // OPEN level (categories when no flyout, section rows otherwise, nested
  // rows when a submenu flyout is open). Enter needs no handler on plain
  // rows — the focused row is a real button.
  const moveFocus = (dir: 1 | -1) => {
    const container =
      nested != null ? nestedRef.current : openSection != null ? sectionRef.current : panelRef.current
    if (container == null) return
    const rows = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '.app-menu-cat:enabled, .app-menu-item:enabled',
      ),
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

  // The flyout rows' navigation inside the open flyout: arrows cycle the
  // rows, ArrowLeft backs out one level (the Windows menubar reflex),
  // focusing the category row the flyout belongs to.
  const flyoutNav = (
    e: React.KeyboardEvent,
    level: 'section' | 'nested',
    categoryIndex: number | null,
  ) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      moveFocus(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      moveFocus(-1)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      e.stopPropagation()
      if (level === 'nested') {
        setNested(null)
        sectionRef.current
          ?.querySelectorAll<HTMLButtonElement>('.app-menu-item:enabled')[0]
          ?.focus()
      } else {
        setOpenSection(null)
        focusCategory(categoryIndex)
      }
    }
  }

  const focusCategory = (index: number | null) => {
    if (index == null) return
    panelRef.current
      ?.querySelector<HTMLButtonElement>(`[data-cat-index="${index}"]`)
      ?.focus()
  }

  const toggleSection = (index: number, section: MenuSectionView, top: number) => {
    if (openSection?.index === index) {
      setOpenSection(null)
      setNested(null)
      return
    }
    setNested(null)
    setOpenSection({ index, section, top })
  }

  // The menubar reflex: once ONE category flyout is open, hovering another
  // category switches to it (no second click needed).
  const hoverSection = (index: number, section: MenuSectionView, top: number) => {
    if (openSection == null || openSection.index === index) return
    setNested(null)
    setOpenSection({ index, section, top })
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
        const isOpen = nested != null && nested.items === item.items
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
                setNested(null)
                return
              }
              setNested({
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
      style={{ top: pos.top, left: pos.left }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          moveFocus(1)
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          moveFocus(-1)
        } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
          // On a CATEGORY row: open its flyout and lead focus into the
          // first row (the menubar keyboard model). Enter on a plain row
          // clicks it natively — the focused element here is always a
          // category when the panel itself holds focus.
          const active = document.activeElement
          const row =
            active instanceof HTMLButtonElement &&
            active.dataset.catIndex != null
              ? active
              : null
          if (row == null) return
          e.preventDefault()
          const index = Number(row.dataset.catIndex)
          const section = sections[index]
          if (section == null) return
          setNested(null)
          setOpenSection({ index, section, top: row.offsetTop })
          // Focus lands after the flyout mounts — one frame.
          requestAnimationFrame(() => {
            sectionRef.current
              ?.querySelectorAll<HTMLButtonElement>('.app-menu-item:enabled')[0]
              ?.focus()
          })
        } else if (e.key === 'ArrowLeft') {
          if (openSection == null) return
          e.preventDefault()
          const index = openSection.index
          setOpenSection(null)
          setNested(null)
          focusCategory(index)
        }
      }}
    >
      {sections.map((section, i) => (
        <button
          key={section.id}
          className={`app-menu-cat${openSection?.index === i ? ' is-open' : ''}`}
          role="menuitem"
          aria-haspopup="true"
          aria-expanded={openSection?.index === i}
          data-cat-index={i}
          onClick={(e) => {
            e.stopPropagation()
            toggleSection(i, section, (e.currentTarget as HTMLElement).offsetTop)
          }}
          // The menubar reflex: with a flyout open, hovering another
          // category switches to it.
          onMouseEnter={(e) =>
            hoverSection(i, section, (e.currentTarget as HTMLElement).offsetTop)
          }
        >
          <span className="app-menu-cat__label">{section.label}</span>
          <span className="app-menu-cat__chevron">
            <IconChevronRight />
          </span>
        </button>
      ))}
      {openSection != null && (
        <div
          className="app-menu-flyout"
          ref={sectionRef}
          role="menu"
          aria-label={openSection.section.label}
          data-testid={`app-menu-flyout-${openSection.section.id}`}
          style={{ top: openSection.top }}
          onKeyDown={(e) => flyoutNav(e, 'section', openSection.index)}
        >
          {openSection.section.items.map((item, i) =>
            renderRow(item, `${openSection.section.id}-${i}`),
          )}
          {nested != null && (
            <div
              className="app-menu-flyout is-nested"
              ref={nestedRef}
              role="menu"
              style={{ top: nested.top }}
              onKeyDown={(e) => flyoutNav(e, 'nested', openSection.index)}
            >
              {nested.items.map((item, i) => renderRow(item, `nested-${i}`))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
