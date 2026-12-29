// appMenuBar — the macOS native menu bar builder (v2.3.0, story #82).
//
// One thin surface over the SAME pure map the Windows/Linux ☰ renders
// (plan decision 2): the sections come from menuSectionsFor('mac', …), the
// app submenu (About / Hide / Quit) from APP_MENU_SECTION, the shortcut
// lines from chordToAccelerator over the EFFECTIVE bindings — so a rebind
// in Settings shows in the native labels the moment the shell rebuilds the
// bar (no restart). The builder EXECUTES nothing: every click dispatches
// the item's id through the shell's seams via `onAction` (dispatchShortcut
// for the 11 rebindable actions, dispatchMenuAction for the menu-only ones
// — one execution path, the #173 registry/handler split carried into the
// menus).
//
// Kept OUT of appMenus.ts so the map stays pure (no Tauri import there):
// this module is the only place that touches @tauri-apps/api/menu. The
// click handlers capture their own id/value closures (the accelerator's
// Ctrl stays Ctrl — the webview matcher fires on ctrlKey, so the native
// label must name the same modifier, never Cmd, for the chord to hold; the
// Meta+, slot maps to Cmd, the macOS preferences convention).
//
// The macOS gate lives here TOO (belt and braces with the shell's): on a
// non-mac UA the init is a no-op and the builder is never called —
// Windows/Linux render no native bar (the ☰ is their surface).

import { Menu, MenuItem, PredefinedMenuItem, Submenu } from '@tauri-apps/api/menu'
import { isMacOS } from './platform'
import {
  APP_MENU_SECTION,
  chordToAccelerator,
  menuSectionsFor,
  type MenuDynamicSources,
  type MenuItemView,
  type MenuRole,
} from './appMenus'
import type { ActionId, MenuActionId } from './actionRegistry'

export type AppMenuBarInput = {
  // The dynamic sources injected at build time (the detected shells, the
  // Help links) — the same data the ☰ dropdown receives.
  sources: MenuDynamicSources
  // The EFFECTIVE binding table (defaults + saved overrides) — the source
  // of the native accelerators.
  bindings: Record<ActionId, string>
  // The dispatch seam (F2): resolve one clicked id. The builder never
  // executes anything itself.
  onAction: (id: ActionId | MenuActionId, value?: string) => void
}

// One predefined (native-role) item — the map's MenuRole strings are
// Tauri's PredefinedMenuItem kinds verbatim; 'About' builds with no
// metadata (the OS renders the app name/version it already knows).
function predefinedItem(role: MenuRole) {
  return PredefinedMenuItem.new({
    item: role === 'About' ? { About: null } : role,
  })
}

// Build ONE renderable item into its Tauri instance. Click handlers close
// over the item's own id (and value, for the parameterized menu-only ids —
// the shell picker's shell, a placement value), so the composite ids on the
// items are purely for debugging/lookup, never for routing.
async function buildItem(
  item: MenuItemView,
  onAction: AppMenuBarInput['onAction'],
): Promise<MenuItem | PredefinedMenuItem | Submenu> {
  switch (item.kind) {
    case 'action': {
      const accelerator = item.chord != null ? chordToAccelerator(item.chord) : null
      return MenuItem.new({
        id: `action:${item.id}`,
        text: item.label,
        ...(accelerator != null ? { accelerator } : {}),
        action: () => onAction(item.id),
      })
    }
    case 'menu-action':
      return MenuItem.new({
        id: `menu:${item.id}:${item.value ?? ''}`,
        text: item.label,
        action: () => onAction(item.id, item.value),
      })
    case 'separator':
      return PredefinedMenuItem.new({ item: 'Separator' })
    case 'role':
      return predefinedItem(item.role)
    case 'submenu':
      return Submenu.new({
        id: `submenu:${item.label}`,
        text: item.label,
        items: await Promise.all(
          item.items.map((child) => buildItem(child, onAction)),
        ),
      })
  }
}

/// Build the native menu bar from the shared map and set it as the app
/// menu. macOS ONLY: a non-mac UA (or a Tauri-less webview) is a no-op —
/// nothing is constructed and no capability fires. Re-invocable: the shell
/// rebuilds when a `shortcut-*` setting changes, and `setAsAppMenu` swaps
/// the bar wholesale (the previous menu is released).
export async function initAppMenuBar(input: AppMenuBarInput): Promise<void> {
  if (!isMacOS(navigator.userAgent)) return
  // The sections resolve exactly what the ☰ would render on 'mac' — one
  // map, two surfaces; the app submenu rides first (macOS's app menu is
  // the bar's first submenu).
  const sections = menuSectionsFor('mac', input.sources, input.bindings)
  const appSubmenu = await Submenu.new({
    id: `submenu:${APP_MENU_SECTION.id}`,
    text: APP_MENU_SECTION.label,
    items: await Promise.all(
      APP_MENU_SECTION.items.map((item) => buildItem(item, input.onAction)),
    ),
  })
  const sectionSubmenus = await Promise.all(
    sections.map(async (section) =>
      Submenu.new({
        id: `submenu:${section.id}`,
        text: section.label,
        items: await Promise.all(
          section.items.map((item) => buildItem(item, input.onAction)),
        ),
      }),
    ),
  )
  const menu = await Menu.new({
    id: 'umux-app-menu',
    items: [appSubmenu, ...sectionSubmenus],
  })
  const previous = await menu.setAsAppMenu()
  // The swapped-out bar is a Resource: release it so rebuilds (rebinds,
  // shell detections) do not accumulate native menus.
  if (previous != null) void previous.close().catch(() => {})
}
