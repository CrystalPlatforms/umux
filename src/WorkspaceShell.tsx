// WorkspaceShell — the workspace switcher UI (Phase 6 / #7).
//
//   - On mount: load workspace definitions from the Rust WorkspaceStore via
//     `load_workspaces`; seed state (activeId = first workspace, or null).
//   - Create: the header "+" reveals a name input; committing creates a
//     workspace, makes it active, and persists via `save_workspaces`.
//   - Rename: the pencil icon per row reveals an inline edit; persists on commit.
//   - Switch: clicking a workspace sets it active. Every workspace's panel
//     stays mounted (hidden when inactive) so each keeps its own shell state.
//   - Context menu (right-click): "New workspace" everywhere; the header menu
//     additionally exposes window Minimize / Maximize / Close (Tauri window API).
//
// UI glue verified by Adam on Ubuntu/Wayland; the testable core lives in
// ./workspaces (pure state) and the Rust WorkspaceStore (persistence).

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { emit, listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
// #107 / story 16: the app's own version API — the Settings updater row
// reads the INSTALLED version from here, never a hardcoded string.
import { getVersion } from '@tauri-apps/api/app'
// Issue #72: clicking a listening port opens http://localhost:{port} in the
// system browser (the clipboard copy stays).
import { openPath, revealItemInDir, openUrl } from '@tauri-apps/plugin-opener'
// Issue #74: after the factory reset wipes the store, the app relaunches so
// the user actually lands in the fresh first-run state.
import { relaunch } from '@tauri-apps/plugin-process'
import { TerminalSurface } from './TerminalSurface'
import { EmptyState } from './EmptyState'
import {
  emptyState,
  createWorkspace,
  renameWorkspace,
  openWorkspace,
  deleteWorkspace,
  setWorkspacePinned,
  createGroup,
  renameGroup,
  deleteGroup,
  deleteGroupSubtree,
  isGroupEmpty,
  moveNode,
  moveNodes,
  moveToNewGroup,
  closeWorkspaces,
  deleteNodes,
  setNodesPinned,
  batchDeleteWorkspaceCount,
  isNodePinned,
  toggleCollapse,
  unpackGroup,
  setGroupPinned,
  groupSubtreeIds,
  activeAgentCount,
  flattenSidebar,
  addTab,
  closeTab,
  moveTabGroup,
  moveTabsToWorkspace,
  closeTabs,
  switchTab,
  renameTab,
  setTabPinned,
  separateTab,
  sortTabsPinnedFirst,
  activeTabOf,
  panelJumpActions,
  applyJumpActions,
  splitPanel,
  resizePanel,
  closePanel,
  focusPanel,
  activePanelOf,
  bootState,
  defaultGenId,
  panelIdsOf,
  panelOriginOf,
  panelLocationOf,
  upsertPanelCwd,
  toggleZoom,
  zoomedPanelOf,
  setWorkspaceColor,
  setTabColor,
  setGroupColor,
  COLOR_PALETTE,
  type Group,
  type Panel,
  type Workspace,
  type WorkspaceState,
} from './workspaces'
import { applyGatewayOp } from './gatewayOps'
import { handleLiveOp, type LiveOpDeps } from './liveOps'
import {
  computeSidebarDrop,
  computeTabDrop,
  dropLineInList,
  type SidebarDrop,
  type SidebarRegion,
  type TabDrop,
  type TabRegion,
} from './dragInsertion'
import { boxes, leafIds, type LayoutNode, type Orientation, type Container } from './PaneLayout'
import { matchShortcut, activeTagOf } from './shortcuts'
import { effectiveBindings, MENU_ACTIONS, type ActionId, type MenuActionId } from './actionRegistry'
import { initAppMenuBar } from './appMenuBar'
import { menuSectionsFor, type MenuDynamicSources, type MenuPlatform } from './appMenus'
import { CommandPaletteDialog } from './CommandPaletteDialog'
import {
  toggleInSelection,
  clearSelection,
  isMacPlatform,
  isMultiSelectModifier,
} from './selection'
// Tab multi-select (#106): the pure selection state — the batch ACTIONS over
// it (moveTabGroup / moveTabsToWorkspace / closeTabs) come from workspaces
// above.
import {
  toggleTabInSelection,
  rangeTabSelection,
} from './tabSelection'
import { NotificationMuteButton } from './NotificationMuteButton'
import { AgentStatusIndicator } from './AgentStatusIndicator'
import { AgentStatusMachine, WaitingPingGate, type AgentStatus } from './agentStatus'
import {
  emptyAgentsView,
  reconcileAgentsView,
  type AgentViewRow,
  type AgentsViewRuntime,
} from './agentsView'
import {
  initialUnreadMarkers,
  notePanelViewed,
  notePresenceFlip,
  noteStatusTransition,
  unreadVisible,
  forgetPanel,
  mostRecentUnread,
  type UnreadMarkers,
} from './unreadMarkers'
import { type NotificationTarget } from './notificationRouting'
import { aiCliNameOf } from './aiCli'
import { SettingsDialog } from './SettingsDialog'
import { AppMenuDropdown } from './AppMenuDropdown'
import { CloseConfirmDialog } from './CloseConfirmDialog'
import { WhatsNewDialog } from './WhatsNewDialog'
import { checkWhatsNew, WHATS_NEW_LINKS, WHATS_NEW_STORAGE_KEY, type WhatsNewCheck } from './whatsNew'
import {
  ImportWizard,
  cmuxImportSource,
  herdrImportSource,
  type ImportWizardSource,
} from './ImportWizardDialog'
import { scopeWorkspaceState, type TransferSourceState } from './transferWizard'
import type { ImportPreview, ImportPreviewGroup } from './importWizard'
import { applySettingByKey, coerceSettings, defaultSettings, type Settings } from './settings'
// #139 (v2.1.0): the accent setting paints the root custom properties.
import { applyAccentVars } from './accent'
import { applyBgVars } from './appBg'
// v2.1.0 UX polish: mount-through-exit for the menus, dropdowns and modals
// (the `.is-closing` hold), with the content frozen for the value-driven ones.
import { usePopPresence, usePopShown } from './popPresence'
import {
  detectShells,
  newTabArrowVisible,
  tabShellOptions,
  type ShellEntry,
} from './shellDetector'
import { isWindowsPlatform } from './importWizard'
import { applyBranchAnswers, branchDirsByTab, branchQueryDirs } from './tabBranch'
import { tabFolderLines, formatFolderTail } from './tabFolders'
import type { LivebarRowData } from './livebarSegments'
import { LivebarPanel } from './livebar'
import { isMacOS } from './platform'
import { formatPorts, localPtyIds, unionPorts } from './tabPorts'
import {
  defaultUpdaterApi,
  downloadProgressText,
  runCheck,
  runInstall,
  UpdateFlowError,
  type UpdateState,
  type UpdateResource,
} from './updater'
// Issue #100: every UI icon is a Tabler icon now (named imports only —
// tree-shaking; the mapping table lives at plans/umux-v2.1.0-icon-mapping.md).
// Sizes stay owned by the per-context CSS rules (`.icon-btn svg`, `.menu-item
// svg`, …), which override the icons' width/height attributes; the stroke is
// Tabler's default 2 — the same weight the hand-rolled set used.
import {
  IconPlus,
  IconChevronDown,
  IconPencil,
  IconContrast,
  IconMinus,
  IconSquare,
  IconX,
  IconLayoutSidebarLeftCollapse,
  IconLayoutSidebarLeftExpand,
  IconPinned,
  IconFolder,
  IconFolderFilled,
  IconFolderPlus,
  IconLayoutColumns,
  IconLayoutRows,
  IconArrowsSplit2,
  IconRefresh,
  IconArrowsDiagonal,
  IconArrowsDiagonalMinimize,
  IconSettings,
  IconMoonStars,
  IconMenu2,
} from '@tabler/icons-react'

// The Custom color entry's uncontrolled seed (issue 163): the native
// <input type="color"> starts here and is reset to it after every pick, so
// re-picking the node's current color always fires change (the shared toggle
// then clears it — exactly the palette rows' "again to clear" semantics).
const CUSTOM_COLOR_SEED = '#6aa0ff'

/// The empty "viewed panels" set (v2.1.0 PO round 5): the window is in the
/// background (or nothing is open), so NOTHING counts as viewed and every
/// mark renders. A stable identity keeps the consumers' memo deps quiet.
const EMPTY_VIEWED: ReadonlySet<string> = new Set()

/// Render-only name truncation (PO round 4): a DISPLAYED label longer than
/// `max` characters shows the first `max` plus an ellipsis. Storage never
/// truncates — the name behind the label is untouched, so renames, folder
/// lines and tooltips keep the full string.
function truncateLabel(name: string, max: number): string {
  return name.length > max ? `${name.slice(0, max)}…` : name
}

// --- Context menu state ------------------------------------------------------

/// The sidebar view switcher's tabs (#130, v2.0.0). The keys double as the
/// `switcherLabels` settings fields, so one lookup renders the (renameable)
/// label for each. `agents` only appears as a tab while the Agents View
/// placement is "separate" (#135). `ssh` survives in the union ONLY as the
/// settings label's key — the switcher renders no SSH tab (PO 2026-12-14:
/// no coming-soon placeholders in the UI; v2.5.0 slots the view in without
/// touching the switcher again).
type SidebarView = 'local' | 'agents' | 'ssh'

type MenuState = {
  x: number
  y: number
  header: boolean
  workspaceId?: string
  // Set when the menu was opened from a TERMINAL TAB (#37 follow-up): the
  // tab-scoped actions (Rename tab / Pin tab / Close tab) show instead of
  // the workspace-list actions.
  tabId?: string
  // Set when the menu was opened from a VIEW-SWITCHER tab (#130, v2.0.0):
  // the switcher's own action (Rename) shows alone.
  switcherFor?: SidebarView
  // Set when the menu was opened from a GROUP row (#48): the group actions
  // (Rename group / Delete group) show alongside the shared ones.
  groupId?: string
  // Set when the "Move to group…" picker is open for this WORKSPACE (#49):
  // the whole menu renders the picker — existing groups as buttons, plus an
  // inline field that creates a group and files the workspace into it.
  groupPickerFor?: string
  // The picker was opened from the BATCH selection menu (#53): picking a
  // group moves EVERY selected node, not the single workspace.
  batchMove?: boolean
  // Set when the COLOR swatch picker is open for this WORKSPACE (#69):
  // the whole menu renders the eight palette swatches plus the clear entry
  // (the same in-place swap the group picker uses).
  colorPickerFor?: string
  // Set when the menu was opened from a TERMINAL TAB that belongs to a live
  // multi-selection (#106): the FROZEN batch tab ids, resolved ONCE at open
  // time from the then-current selection. Both the menu press AND its
  // trailing contextmenu event open the menu — freezing the ids on the menu
  // object itself means the second open can never drop them, and the menu's
  // batch-ness never depends on render-time selection state.
  tabBatchIds?: string[]
  // Set when the "Move to workspace ▸" picker is open for the tab BATCH
  // (#106): the whole menu renders one button per OTHER workspace; picking
  // one moves the selected tabs there. Holds the SOURCE workspace id.
  wsPickerFor?: string
} | null

/// A mouse press that should open the context menu: the right button, or
/// Ctrl+click on macOS (the macOS right-click — on Linux/Windows Ctrl+click
/// is the multi-select modifier instead, #53, so the menu gesture is gated
/// to the Mac). macOS trackpads additionally deliver a two-finger click as a
/// right mousedown WITHOUT a DOM `contextmenu` event, so the menu must open
/// here too, not only on `onContextMenu`.
function isMenuPress(e: React.MouseEvent): boolean {
  return e.button === 2 || (e.ctrlKey && e.button === 0 && isMacPlatform())
}

/// Human-readable label for a tab (confirmations, menu): the workspace's
/// name plus the tab's own name, falling back to its positional number.
function tabMenuLabel(ws: Workspace | undefined, tabId: string, index: number): string {
  const tab = ws?.tabs?.find((t) => t.id === tabId)
  return `${ws?.name ?? 'workspace'} · ${tab?.name ?? `Tab ${index + 1}`}`
}

// PanelSurfaces — renders a workspace's split tree as a FLAT list of
// absolutely-positioned terminal panes plus divider bars (v0.2 Phase 1 / #25).
// Every pane is keyed by its stable leaf id inside this one stable parent, so
// tree-shape changes (split, close, resize) only reposition surfaces — a
// terminal is never remounted, and its shell/content survives. This is the
// fix for close-remounts: the earlier recursive flex tree re-created DOM
// nodes whenever a split collapsed, killing every shell below it.
//
// Pane/divider geometry comes from PaneLayout.boxes (pure), measured from the
// live container via ResizeObserver. Divider drags report the split node's id
// plus the node's own extent, so the minimum-size clamp in setRatio is correct
// at any nesting depth.
const DIVIDER_PX = 6

type PanelSurfacesProps = {
  workspaceId: string
  workspaceName: string
  layout: LayoutNode
  activePanelId: string | null
  // Whether THIS workspace is the active one (HITL): the focused pane of its
  // active tab pulls keyboard focus, so a switch makes the terminal typable
  // immediately. Inactive workspaces' panes never take focus.
  focused: boolean
  // Identity of the tree's first leaf — per-leaf panel config (v0.2 Phase 5 /
  // #29) with a legacy fallback: a leaf with its own entry uses it; the first
  // leaf additionally falls back to the config's first entry (the pre-v0.2
  // shape stored one entry for the workspace's only panel).
  firstLeafId: string
  panels: Panel[] | undefined
  // Zoom view state (#40 / story 48): the tab's zoomed panel id, or null when
  // the tab renders its normal layout. Pure overlay — the tree still feeds
  // `boxes`; the zoomed pane just renders full-size over the hidden rest.
  zoomedPanelId: string | null
  onToggleZoom: (panelId: string) => void
  onResize: (splitId: string, ratio: number, container: Container) => void
  onResizeEnd: () => void
  onClose: (panelId: string) => void
  onFocusPanel: (panelId: string) => void
  // Per-panel status signals (v0.2 Phase 2 / #26): the shell owns one status
  // machine per panel; surfaces report activity/completion. Rendering lives on
  // the workspace row in the sidebar (Adam's call), not in the panel chrome.
  onPanelActivity: (panelId: string, bytes: number) => void
  onPanelCompletion: (panelId: string) => void
  onPanelViewportResize: (panelId: string) => void
  onPanelUserInput: (panelId: string, submitted: boolean) => void
  // v0.2 Phase 4 / #28 + Phase 5 / #29: a surface reports the backend handle
  // it was assigned (and whether it is a remote/SSH one), so the shell can
  // ask "is a live process running in this panel?" before a close and read
  // the shell process's cwd for the session snapshot.
  onPanelOpened: (panelId: string, ptyId: number, remote: boolean) => void
  // Per-panel statuses (HITL round 3: 3 splits = 3 chips). The workspace row
  // keeps its aggregate; each pane additionally shows its own dot + label.
  statuses: Record<string, AgentStatus>
  // Settings gate (v0.2 Phase 3 / #27): when the agent-status toggle is off,
  // panes render no indicator at all — the machines keep running so flipping
  // the toggle back on is instant and lossless.
  statusEnabled: boolean
  // The Settings default shell (#77, v1.6.0): every LOCAL surface spawns
  // through it (covering the "+" button, the new-tab shortcut, and restored
  // sessions — they all mount the same surfaces). SSH surfaces never receive
  // it; the remote default shell is the server's call.
  shell?: string
  // This tab's id (#86, v1.7.0): with the workspace id it locates every
  // panel's daemon session for the relaunch rebind.
  tabId: string
  // The tab's #144 restart counter: a value change re-keys every surface of
  // the tab, so each closes its PTY and boots a fresh shell — "restart this
  // terminal pane(-s) completely" from the tab context menu.
  restartToken?: number
  // Unread markers (#56, v2.0.0): the host decides per pane (it owns the
  // marked record, the statuses and the viewed answer — `focused &&
  // activePanelId === p.id` here); an unread pane wears a RING. This is not
  // a status chip: chips stay on the workspace rows (#37 rule).
  isPanelUnread: (panelId: string) => boolean
  // The Sleep action (v2.1.0 PO round 4, ref #162): the host owns the
  // suspended set — Sleep IS Close (the same close ops remove the element),
  // the panels' PTYs are only SUSPENDED instead of killed. This predicate is
  // the synchronous truth the surfaces consult (see TerminalSurface's
  // asleep): a panel that reads true at unmount was SLEPT, not closed — its
  // PTY stays suspended in the backend, so the teardown must not close it.
  isPanelAsleep: (panelId: string) => boolean
}

function PanelSurfaces({ workspaceId, workspaceName, tabId, layout, activePanelId, focused, firstLeafId, panels, zoomedPanelId, onToggleZoom, onResize, onResizeEnd, onClose, onFocusPanel, onPanelActivity, onPanelCompletion, onPanelViewportResize, onPanelUserInput, onPanelOpened, statuses, statusEnabled, shell, restartToken, isPanelUnread, isPanelAsleep }: PanelSurfacesProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  // Track the container's box so pane geometry follows window resizes.
  useEffect(() => {
    const el = containerRef.current
    if (el == null || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setSize({ width: r.width, height: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { panes, dividers } = boxes(layout, size, DIVIDER_PX)

  /// A pane's stored config (cwd / SSH target), by leaf id with the
  /// first-leaf legacy fallback described on the `panels` prop. `?? []` keeps
  /// a hand-edited config (no panels array) from crashing the render.
  const metaFor = (paneId: string): Panel | undefined => {
    const list = panels ?? []
    const own = list.find((m) => m.id === paneId)
    if (own != null) return own
    return paneId === firstLeafId ? list[0] : undefined
  }

  // Drag a divider: the pointer's position along the split's axis becomes the
  // ratio over the DIVIDABLE length (axis minus this divider's own gap), so
  // the bar lands under the cursor. Capture/release on window so the drag
  // continues beyond the thin hit area.
  const startDrag = (d: (typeof dividers)[number]) => (e: React.PointerEvent) => {
    e.preventDefault()
    const horizontal = d.orientation === 'horizontal'
    const rect = d.splitRect

    const onMove = (ev: PointerEvent) => {
      const avail = horizontal ? rect.width - DIVIDER_PX : rect.height - DIVIDER_PX
      if (avail <= 0) return
      const pos = horizontal ? ev.clientX - rect.x : ev.clientY - rect.y
      onResize(
        d.id,
        pos / avail,
        // The clamp axis is the space the two panes actually share.
        horizontal
          ? { width: avail, height: rect.height }
          : { width: rect.width, height: avail },
      )
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onResizeEnd()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div
      ref={containerRef}
      className="panel-surfaces"
      data-testid={`panel-surfaces-${workspaceId}`}
    >
      {panes.map((p) => {
        // Stable, human-readable panel tag for notifications and the close
        // button — position names (left/right) stop working with N panels.
        const short = p.id.slice(0, 4)
        const meta = metaFor(p.id)
        // Zoom overlay (#40): the zoomed pane renders percent-sized over the
        // whole tab; covered panes stay MOUNTED but hidden (display:none —
        // the same contract inactive tabs follow, so their shells and PTY
        // streams keep running; the reveal re-fits via ResizeObserver).
        const zoomed = zoomedPanelId === p.id
        const covered = zoomedPanelId != null && !zoomed
        const panelUnread = isPanelUnread(p.id)
        const classes = [
          'surface',
          activePanelId === p.id ? 'is-active' : '',
          zoomed ? 'is-zoomed' : '',
          covered ? 'is-hidden' : '',
          // Unread ring (#56): an agent finished in this pane while nobody
          // was looking at it. The viewed pane can never wear it — the mark
          // clears on view before it could render.
          panelUnread ? 'is-unread' : '',
        ]
          .filter(Boolean)
          .join(' ')
        return (
          <div
            key={p.id}
            className={classes}
            data-panel-id={p.id}
            style={
              zoomed
                ? { left: 0, top: 0, width: '100%', height: '100%' }
                : { left: p.rect.x, top: p.rect.y, width: p.rect.width, height: p.rect.height }
            }
            onClick={() => onFocusPanel(p.id)}
          >
            <TerminalSurface
              label={`${workspaceName} · ${short}`}
              sshTarget={meta?.sshTarget}
              cwd={meta?.workingDirectory}
              // #144: the tab's restart counter — a flip tears this surface
              // down and boots it fresh (old shell closed, new one spawned).
              restartToken={restartToken}
              // #77: the Settings default shell rides LOCAL panels only —
              // a remote panel's shell is always the server's default.
              shell={meta?.sshTarget !== undefined ? undefined : shell}
              // The focused pane of the active tab of the ACTIVE workspace
              // owns the keyboard (HITL): a switch focuses it instantly.
              focused={focused && activePanelId === p.id}
              // #86: the rebind ids — the daemon records each session
              // under this triple so a relaunch can rebind to it.
              context={{
                workspaceId,
                tabId,
                panelId: p.id,
              }}
              onActivity={(bytes) => onPanelActivity(p.id, bytes)}
              onCompletion={() => onPanelCompletion(p.id)}
              onViewportResize={() => onPanelViewportResize(p.id)}
              onUserInput={(submitted) => onPanelUserInput(p.id, submitted)}
              onOpened={(ptyId) => onPanelOpened(p.id, ptyId, meta?.sshTarget !== undefined)}
              // Sleep (v2.1.0 PO round 4, ref #162): a LIVE getter, not a
              // value — the surface reads the host's suspended set at
              // unmount time (a slept panel unmounts in the very commit that
              // would first render it asleep, so a captured boolean would
              // always miss) to leave its PTY suspended instead of closing it.
              asleep={() => isPanelAsleep(p.id)}
            />
            {statusEnabled && (
              <AgentStatusIndicator status={statuses[p.id] ?? 'idle'} />
            )}
            <PanelZoomButton
              zoomed={zoomed}
              short={short}
              onToggle={() => onToggleZoom(p.id)}
            />
            <PanelCloseButton onClose={() => onClose(p.id)} short={short} />
          </div>
        )
      })}
      {zoomedPanelId == null &&
        dividers.map((d) => (
          <div
            key={d.id}
            className={`divider divider-${d.orientation}`}
            style={{ left: d.rect.x, top: d.rect.y, width: d.rect.width, height: d.rect.height }}
            role="separator"
            aria-label="Resize panels"
            onPointerDown={startDrag(d)}
          />
        ))}
    </div>
  )
}

type PanelCloseButtonProps = { onClose: () => void; short: string }

function PanelCloseButton({ onClose, short }: PanelCloseButtonProps) {
  return (
    <button
      className="panel-close"
      aria-label={`Close panel ${short}`}
      title="Close panel"
      onClick={(e) => {
        e.stopPropagation()
        onClose()
      }}
    >
      <IconX />
    </button>
  )
}

type PanelZoomButtonProps = { zoomed: boolean; short: string; onToggle: () => void }

/// The Agents View rows (v2.0.0 / #128/#129, plan F5) — shared by BOTH
/// placements (the docked section and the separate switcher view). Each row
/// renders F3's model: status chip + tab name (+ the workspace name when the
/// rows span workspaces) + folder tail; the whole row CLICKS through F2's
/// navigator (expand → switch → activate → focus), which also clears the
/// panel's unread marker. An unread row wears the underline — the same
/// conjunction the pane ring and tab badge render from. The row of the
/// panel being VIEWED right now (#152) wears `is-active` — the same
/// `viewedPanelId` (focused pane of the active tab of the active workspace)
/// that highlights the active tab and pane. NO empty state: an empty Agents
/// View renders nothing but its header (the callers decide).
function AgentsRowList({
  rows,
  spanWorkspaces,
  activePanelId,
  onJump,
  testPrefix,
}: {
  rows: AgentViewRow[]
  spanWorkspaces: boolean
  activePanelId: string | null
  onJump: (panelId: string) => void
  testPrefix: string
}) {
  return (
    <ul className="agents-rows" data-testid={`${testPrefix}-rows`}>
      {rows.map((row) => (
        <li key={row.panelId}>
          <button
            type="button"
            className={`agents-row${row.unread ? ' is-unread' : ''}${
              row.panelId === activePanelId ? ' is-active' : ''
            }`}
            data-testid={`${testPrefix}-row-${row.panelId}`}
            title={row.folder ?? row.workspace}
            onClick={() => onJump(row.panelId)}
          >
            <AgentStatusIndicator status={row.status} />
            {spanWorkspaces && (
              <span className="agents-row__workspace">{row.workspace}</span>
            )}
            <span className="agents-row__tab">{row.tab}</span>
            {row.folder != null && (
              <span className="agents-row__folder">{formatFolderTail(row.folder)}</span>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}

/// The per-pane zoom toggle (#40 / story 48): expands THIS panel to fill the
/// tab and — zoomed — offers the reverse. Toggles the exact same state the
/// Ctrl+Shift+Z shortcut does.
function PanelZoomButton({ zoomed, short, onToggle }: PanelZoomButtonProps) {
  return (
    <button
      className="panel-close panel-zoom"
      aria-label={zoomed ? `Unzoom panel ${short}` : `Zoom panel ${short}`}
      title={zoomed ? 'Unzoom panel' : 'Zoom panel'}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
    >
      {zoomed ? <IconArrowsDiagonalMinimize /> : <IconArrowsDiagonal />}
    </button>
  )
}

export function WorkspaceShell() {
  const [state, setState] = useState<WorkspaceState>(emptyState)
  // What the inline create form is making (#48): a workspace or a GROUP —
  // same interaction pattern (header action / context menu -> inline name
  // field -> commit on Enter), null = nothing being created.
  const [creatingKind, setCreatingKind] = useState<'workspace' | 'group' | null>(null)
  const [draftName, setDraftName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  // Group inline rename (#48): the same one-edit-at-a-time pattern the
  // workspace rename uses, keyed by group id.
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null)
  const [editGroupName, setEditGroupName] = useState('')
  // The "Move to group…" picker's fresh-name field (#49).
  const [newGroupName, setNewGroupName] = useState('')
  // Header "+" dropdown (round 2, Adam): ONE button unfolds the choice of
  // what to create — a workspace or a group — instead of two sibling icons.
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  // The "+" dropdown plays its exit animation through the popPresence hold
  // (v2.1.0 UX polish).
  const createMenuPop = usePopPresence(createMenuOpen)
  const createMenuRef = useRef<HTMLDivElement | null>(null)
  // Tab rename (#37 follow-up): which TAB is being renamed inline (double
  // click or the tab menu) and the draft name.
  const [editingTab, setEditingTab] = useState<{ wsId: string; tabId: string } | null>(null)
  const [editTabName, setEditTabName] = useState('')
  const [menu, setMenu] = useState<MenuState>(null)
  // The context menu's popPresence hold (v2.1.0 UX polish): `menu` is already
  // null while the exit animation plays, so the element renders the frozen
  // last value (`menuRender`) — same content, fading out.
  const menuPop = usePopShown<MenuState>(menu, (m) => m == null)
  const menuRender = menuPop.shown
  // Tab fullscreen (2026-09-08): the workspace+tab whose terminal currently
  // owns the WHOLE shell — sidebar and tab bars are hidden (CSS
  // .is-tab-fullscreen), only the active panel's surface shows. ESC exits;
  // if the tab/workspace disappears underneath (its shell ran `exit`), the
  // guard effect below drops the mode so the chrome comes back.
  const [fullscreenTab, setFullscreenTab] = useState<{
    workspaceId: string
    tabId: string
  } | null>(null)
  // Viewport-clamped menu position (HITL): the menu opens AT the pointer, but
  // a pointer near the window's right/bottom edge used to push half the menu
  // outside the app's bounds. After the menu mounts — in a LAYOUT effect, so
  // the fix lands before the first paint and nothing flickers — its rendered
  // size is measured and the position is pulled back inside the viewport with
  // a small margin.
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (menu == null) {
      setMenuPos(null)
      return
    }
    const width = menuRef.current?.offsetWidth ?? 0
    const height = menuRef.current?.offsetHeight ?? 0
    const margin = 8
    const maxLeft = Math.max(margin, window.innerWidth - width - margin)
    const maxTop = Math.max(margin, window.innerHeight - height - margin)
    setMenuPos({
      left: Math.min(Math.max(margin, menu.x), maxLeft),
      top: Math.min(Math.max(margin, menu.y), maxTop),
    })
  }, [menu])
  // When the current menu was opened (ms epoch). The same gesture can emit a
  // click/contextmenu right AFTER the mousedown that opened the menu (Linux/
  // Windows right-click, macOS Ctrl+click) — those must not close it again.
  const menuOpenedAtRef = useRef(0)
  const [collapsed, setCollapsed] = useState(false)

  // --- View switcher (#130, v2.0.0) ------------------------------------------
  //
  // Which sidebar view is showing. RUNTIME state — Local on every launch
  // (the story names no persistence requirement), and the labels themselves
  // are the PERSISTED half (settings.switcherLabels, B1's keys). The Agents
  // tab exists only in the "separate" placement (#135).
  const [sidebarView, setSidebarView] = useState<SidebarView>('local')
  // Inline label rename (double-click or the context menu's Rename): which
  // tab is being edited and the draft. The INPUT gets the same text-field
  // shortcut suppression every rename field has (activeTagOf).
  const [editingSwitcher, setEditingSwitcher] = useState<SidebarView | null>(null)
  const [editSwitcherLabel, setEditSwitcherLabel] = useState('')
  const switcherLabelOf = (view: SidebarView): string =>
    settingsRef.current.switcherLabels[view]
  const startSwitcherRename = (view: SidebarView) => {
    setEditingSwitcher(view)
    setEditSwitcherLabel(switcherLabelOf(view))
  }
  const commitSwitcherRename = (view: SidebarView) => {
    const label = editSwitcherLabel
    setEditingSwitcher(null)
    setEditSwitcherLabel('')
    // A blank commit is a NO-OP: the old label stays (the per-label defaults
    // live in the load coercion, not here — renaming never reverts).
    if (label.trim() === '') return
    if (label === switcherLabelOf(view)) return
    applySettings({
      switcherLabels: { ...settingsRef.current.switcherLabels, [view]: label },
    })
  }
  const openSwitcherMenu = (e: React.MouseEvent, view: SidebarView) => {
    e.preventDefault()
    e.stopPropagation()
    holdPortsTip()
    portsSeq.current += 1
    setPortsTip(null)
    menuOpenedAtRef.current = Date.now()
    setMenu({ x: e.clientX, y: e.clientY, header: false, switcherFor: view })
  }

  // --- Sidebar resize (HITL 2026-08-30) --------------------------------------
  // The sidebar's right edge is a drag handle: the user widens/narrows it
  // (collapse/expand stays a separate gesture). Floor is the default width
  // (narrower never helps — that's what collapse is for), ceiling ~3/4 of
  // the window so the terminal area always keeps a working slice.
  // Quickupdate 2026-09-12: the width now PERSISTS — the drag still writes
  // local state only (per-move save_settings would hammer the disk), and
  // applySettings saves it once on drag end; load_settings seeds it back on
  // boot. null = the CSS default.
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(null)
  // (The settings→width sync effect lives right after applySettings below —
  // `settings` is declared later in this component and the effect's dependency
  // array is read during render.)
  const [resizingSidebar, setResizingSidebar] = useState(false)
  const sidebarDragRef = useRef<{ startX: number; startWidth: number } | null>(null)
  // The drag's LIVE width, updated on every pointermove — the save on
  // release reads THIS, not the state closure, so the persisted value is
  // always the last-computed width no matter how React batched renders
  // (quickupdate round 2: a hitl run saw the width come back null).
  const sidebarLiveWidthRef = useRef<number | null>(null)
  const SIDEBAR_MIN_WIDTH = 240
  const sidebarMaxWidth = () => Math.floor(window.innerWidth * 0.75)
  // Applied form: a width dragged in a larger window must never eat a
  // smaller one after a restart — clamp to the live min/max at render time.
  const appliedSidebarWidth =
    sidebarWidth != null
      ? Math.min(Math.max(sidebarWidth, SIDEBAR_MIN_WIDTH), sidebarMaxWidth())
      : null
  const onSidebarResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    sidebarDragRef.current = {
      startX: e.clientX,
      startWidth: appliedSidebarWidth ?? SIDEBAR_MIN_WIDTH,
    }
    // No move yet — a bare click on the handle saves nothing.
    sidebarLiveWidthRef.current = null
    setResizingSidebar(true)
  }
  const onSidebarResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = sidebarDragRef.current
    if (drag == null) return
    // Math.round is load-bearing: a Retina trackpad reports fractional
    // clientX, and a fractional width (e.g. 377.5) fails Rust's u32 settings
    // field — one float fails the WHOLE save_settings write, so the width
    // silently never survived a restart (2026-09-16 Mac bug report).
    const next = Math.round(
      Math.min(
        Math.max(drag.startWidth + (e.clientX - drag.startX), SIDEBAR_MIN_WIDTH),
        sidebarMaxWidth(),
      ),
    )
    sidebarLiveWidthRef.current = next
    setSidebarWidth(next)
  }
  const onSidebarResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (sidebarDragRef.current == null) return
    sidebarDragRef.current = null
    const width = sidebarLiveWidthRef.current
    sidebarLiveWidthRef.current = null
    setResizingSidebar(false)
    if (width != null) applySettings({ sidebarWidth: width })
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // The capture may already be gone (pointerup outside) — nothing to do.
    }
  }

  // --- Docked Agents View split (#128/#129/#135, v2.0.0 / plan F5) ----------
  //
  // The docked section sits at the bottom of the Local view behind a
  // VERTICAL (up-down) drag-resizable split — the sidebar's horizontal edge
  // drag is the pattern, rotated: the handle is the section's top edge, and
  // dragging up GROWS the section. The height persists through
  // `agentsViewSplitHeight` (the sidebarWidth precedent: local state during
  // the drag, one settings write on release, load_settings seeds it back).
  // The AGENTS header line itself never resizes — only the rows body does,
  // so the header stays visible at any height (AC's "sensible minimum").
  const [agentsExpanded, setAgentsExpanded] = useState(false)
  const [agentsSplitHeight, setAgentsSplitHeight] = useState<number | null>(null)
  const [resizingAgentsDock, setResizingAgentsDock] = useState(false)
  // The Local section's minimize (#152 PO round 2, v2.1.0): with the docked
  // split the Local header collapses the workspace list, and the Agents dock
  // takes the freed height. RUNTIME state per the PO's "stan per sesja" —
  // never persisted; every launch opens expanded. Gated on the placement at
  // use (below, after the settings declaration): off/separate never collapse
  // the list, whatever this flag says.
  const [localCollapsed, setLocalCollapsed] = useState(false)
  const agentsDockDragRef = useRef<{ startY: number; startHeight: number } | null>(null)
  // The drag's LIVE height, read on release (same discipline as
  // sidebarLiveWidthRef — React batching must not lose the last move).
  const agentsDockLiveHeightRef = useRef<number | null>(null)
  const AGENTS_DOCK_MIN_HEIGHT = 40
  const AGENTS_DOCK_DEFAULT_HEIGHT = 180
  const agentsDockMaxHeight = () =>
    Math.max(AGENTS_DOCK_MIN_HEIGHT, Math.floor(window.innerHeight * 0.6))
  const appliedAgentsDockHeight = Math.min(
    Math.max(agentsSplitHeight ?? AGENTS_DOCK_DEFAULT_HEIGHT, AGENTS_DOCK_MIN_HEIGHT),
    agentsDockMaxHeight(),
  )
  const onAgentsDockResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    agentsDockDragRef.current = {
      startY: e.clientY,
      startHeight: appliedAgentsDockHeight,
    }
    agentsDockLiveHeightRef.current = null
    setResizingAgentsDock(true)
  }
  const onAgentsDockResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = agentsDockDragRef.current
    if (drag == null) return
    // Dragging UP grows the section. Rounded to whole px — the Rust u32
    // settings field rejects floats (the sidebar width's 2026-09-16 bug).
    const next = Math.round(
      Math.min(
        Math.max(drag.startHeight - (e.clientY - drag.startY), AGENTS_DOCK_MIN_HEIGHT),
        agentsDockMaxHeight(),
      ),
    )
    agentsDockLiveHeightRef.current = next
    setAgentsSplitHeight(next)
  }
  const onAgentsDockResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (agentsDockDragRef.current == null) return
    agentsDockDragRef.current = null
    const height = agentsDockLiveHeightRef.current
    agentsDockLiveHeightRef.current = null
    setResizingAgentsDock(false)
    if (height != null) applySettings({ agentsViewSplitHeight: height })
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // Pointerup may land outside — nothing to do.
    }
  }

  // Multi-select (#53): an ordered list of sidebar node ids — workspaces and
  // groups, mixed. RUNTIME-ONLY (never persisted, like the active tab); the
  // pure toggle/clear helpers live in selection.ts, the batch ACTIONS over
  // the set in workspaces.ts. The ref mirrors the list for the mount-time
  // drag/menu closures (same discipline as stateRef).
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds

  // Tab multi-select (#106, stories 12–15): the tab-bar twin of the sidebar
  // selection above. ONE workspace at a time (cross-workspace selection is
  // out of scope) — `wsId` scopes the ids, `anchor` is the Shift+click range
  // start. RUNTIME-ONLY (never persisted); the pure ops live in
  // tabSelection.ts, the batch state ops in workspaces.ts. The ref mirrors
  // for the mount-time drag closures (same discipline as selectedIdsRef).
  const [tabSelection, setTabSelection] = useState<{
    wsId: string
    ids: string[]
    anchor: string | null
  } | null>(null)
  const tabSelectionRef = useRef(tabSelection)
  tabSelectionRef.current = tabSelection

  // --- Live pointer drag & drop (round 3, Adam) -----------------------------
  //
  // HTML5 drag & drop is abandoned here on purpose: WKWebView refuses to
  // start a drag session without transfer data and Tauri's native hook
  // fights the page for drop targets — and neither can show a LIVE
  // insertion line. So rows drag via POINTER events instead: press a row,
  // move past a 4px threshold, and a line follows the pointer showing where
  // the row will land (a group's middle zone highlights instead — the row
  // will FILE into it). Release commits through the same pure ops as before
  // (moveNode / moveTab); Escape cancels. The geometry lives in
  // dragInsertion.ts (pure, unit-tested); this block is glue.
  type ActiveDrag =
    | {
        kind: 'sidebar'
        // The dragged NODE IDS (#53): one for a solo drag, the whole
        // selection when the pressed row was part of a multi-selection.
        ids: string[]
        label: string
        isGroup: boolean
        regions: SidebarRegion[]
        // The dragged nodes' forbidden landings (#51, #53): each selected
        // group contributes its whole subtree, each selected workspace
        // itself — a landing inside any of them is rejected.
        forbidden: ReadonlySet<string>
        listTop: number
        // The list's scroll offset at the last geometry refresh — the line's
        // CSS top lives in CONTENT space (dropLineInList), so a scrolled
        // list must shift every drawn position back down by this.
        listScroll: number
        x: number
        y: number
      }
    | {
        kind: 'tab'
        wsId: string
        id: string
        // The dragged TAB IDS (#106): one for a solo drag, the whole tab
        // selection when the pressed tab was part of a multi-selection.
        ids: string[]
        label: string
        regions: TabRegion[]
        barLeft: number
        // The bar's horizontal scroll offset at the last geometry refresh —
        // the tab line's CSS left is a content-space value (dropLineInList).
        barScroll: number
        x: number
        y: number
      }
  const [drag, setDrag] = useState<ActiveDrag | null>(null)
  const [sideDrop, setSideDrop] = useState<SidebarDrop | null>(null)
  const [tabDrop, setTabDrop] = useState<TabDrop | null>(null)
  // Event-time mirrors: window pointer listeners outlive renders, so they
  // read through refs (same discipline as stateRef below).
  const dragRef = useRef<ActiveDrag | null>(null)
  // The floating ghost pill travels WITH the pointer: its position updates
  // imperatively on every move (state would freeze whenever the landing
  // decision stops changing, and re-rendering the shell per mousemove is
  // waste). React only seeds the initial transform at activation.
  const ghostRef = useRef<HTMLDivElement | null>(null)
  const sideDropRef = useRef<SidebarDrop | null>(null)
  const tabDropRef = useRef<TabDrop | null>(null)
  sideDropRef.current = sideDrop
  tabDropRef.current = tabDrop
  // The press waiting to become a drag (activation happens on first move
  // past the threshold), and whether the CURRENT press did become one —
  // the rows' onClick consumes that flag so a drop never also activates
  // the row underneath.
  const dragCandidate = useRef<
    { kind: 'sidebar' | 'tab'; wsId?: string; id: string; x: number; y: number } | null
  >(null)
  const dragActive = useRef(false)
  const suppressClickRef = useRef(false)
  const listRef = useRef<HTMLUListElement | null>(null)

  /// A press that may become a sidebar drag. Left button only (right /
  /// Ctrl+click belong to the context menu), and never from a button or the
  /// rename input — those keep their own click semantics.
  const beginSidebarDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || e.ctrlKey) return
    if ((e.target as HTMLElement).closest('button, input')) return
    suppressClickRef.current = false
    dragCandidate.current = { kind: 'sidebar', id, x: e.clientX, y: e.clientY }
  }

  /// The tab-bar twin — drags stay inside their own workspace (#45). The
  /// multi-select modifier never starts a drag (#106): Ctrl+click (Cmd on
  /// macOS) toggles the selection instead.
  const beginTabDrag = (e: React.PointerEvent, wsId: string, tabId: string) => {
    if (e.button !== 0 || isMultiSelectModifier(e)) return
    if ((e.target as HTMLElement).closest('button, input')) return
    suppressClickRef.current = false
    dragCandidate.current = { kind: 'tab', wsId, id: tabId, x: e.clientX, y: e.clientY }
  }

  // One set of window-level listeners drives the whole drag lifecycle; they
  // no-op while no press is pending. Reads go through the refs above, so the
  // mount-time closure stays valid forever (same discipline as stateRef).
  useEffect(() => {
    const THRESHOLD = 4

    const clearDrag = () => {
      dragRef.current = null
      dragActive.current = false
      document.body.classList.remove('is-dragging')
      document.body.classList.remove('is-drop-invalid')
      cancelExpand()
      // The trailing click of this gesture must not activate whatever row
      // ends up under the pointer.
      suppressClickRef.current = true
      dragCandidate.current = null
      setDrag(null)
      setSideDrop(null)
      setTabDrop(null)
    }

    // --- Hover-expand + not-allowed cursor (#51) ----------------------------
    //
    // Hovering a COLLAPSED group while a drag is live expands it after a
    // short delay (cmux-style: the drop target opens itself so the row can
    // be filed deeper without a second gesture). One timer at a time,
    // re-armed whenever the hovered group changes; the rows are re-measured
    // after the expand so the live line lands on the NEW layout.
    let expandTimer: number | null = null
    let expandTarget: string | null = null
    const cancelExpand = () => {
      if (expandTimer != null) window.clearTimeout(expandTimer)
      expandTimer = null
      expandTarget = null
    }
    const scheduleExpand = (gid: string) => {
      if (expandTarget === gid) return
      cancelExpand()
      expandTarget = gid
      expandTimer = window.setTimeout(() => {
        expandTimer = null
        expandTarget = null
        persist(toggleCollapse(stateRef.current, gid))
        requestAnimationFrame(() => {
          const d = dragRef.current
          if (d?.kind !== 'sidebar') return
          d.regions = measureSidebarRegions()
          d.listScroll = listRef.current?.scrollTop ?? 0
          dragRef.current = { ...d }
          setDrag(dragRef.current)
        })
      }, 600)
    }

    const applySidebarDrop = (drop: SidebarDrop) => {
      sideDropRef.current = drop
      setSideDrop(drop)
      // The cursor says "not allowed" over a forbidden landing (#51).
      document.body.classList.toggle('is-drop-invalid', drop.rejected)
      // Hovering a COLLAPSED group (its middle zone) opens it after the
      // delay (#51); leaving it — or any rejected zone — cancels the arm.
      if (!drop.rejected && drop.intoGroupId != null) {
        const hovered = stateRef.current.groups.find((g) => g.id === drop.intoGroupId)
        if (hovered?.collapsed === true) scheduleExpand(hovered.id)
        else cancelExpand()
      } else {
        cancelExpand()
      }
    }

    const measureSidebarRegions = (): SidebarRegion[] => {
      const listEl = listRef.current
      return listEl
        ? [...listEl.querySelectorAll<HTMLElement>('.workspace-row')].map((el) => {
            const rect = el.getBoundingClientRect()
            const nodeId = el.dataset.nodeId ?? ''
            const isGroup = el.classList.contains('group-row')
            return {
              id: nodeId,
              kind: isGroup ? 'group' : 'workspace',
              // The row's parent (#51): a group's OWN parentId, a
              // workspace's groupId; null = top level.
              parentId: isGroup
                ? (stateRef.current.groups.find((g) => g.id === nodeId)?.parentId ??
                  null)
                : (stateRef.current.workspaces.find((w) => w.id === nodeId)?.groupId ??
                  null),
              top: rect.top,
              bottom: rect.bottom,
            }
          })
        : []
    }

    const measureTabRegions = (wsId: string): TabRegion[] => {
      const barEl = document.querySelector<HTMLElement>(`[data-testid="tab-bar-${wsId}"]`)
      return barEl
        ? [...barEl.querySelectorAll<HTMLElement>('.tab')].map((el) => {
            const rect = el.getBoundingClientRect()
            return { id: el.dataset.tabId ?? '', left: rect.left, right: rect.right }
          })
        : []
    }

    const activateSidebar = (id: string, x: number, y: number): SidebarRegion[] => {
      const listEl = listRef.current
      const regions: SidebarRegion[] = measureSidebarRegions()
      // A drag started on a row that is part of the multi-selection drags the
      // WHOLE selection (#53); anywhere else it is a solo drag. Dead ids are
      // dropped so the batch move never feeds ghosts into moveNodes.
      const known = (nodeId: string): boolean =>
        stateRef.current.groups.some((g) => g.id === nodeId) ||
        stateRef.current.workspaces.some((w) => w.id === nodeId)
      const ids = selectedIdsRef.current.includes(id)
        ? selectedIdsRef.current.filter(known)
        : [id]
      const isGroup = !stateRef.current.workspaces.some((w) => w.id === id)
      const label =
        ids.length > 1
          ? `${ids.length} items`
          : isGroup
            ? (stateRef.current.groups.find((g) => g.id === id)?.name ?? '')
            : (stateRef.current.workspaces.find((w) => w.id === id)?.name ?? '')
      // Forbidden landings (#51, #53): the union of every dragged group's
      // subtree plus each dragged workspace itself.
      const forbidden = new Set<string>()
      for (const nodeId of ids) {
        if (stateRef.current.groups.some((g) => g.id === nodeId)) {
          for (const sub of groupSubtreeIds(stateRef.current, nodeId)) forbidden.add(sub)
        } else {
          forbidden.add(nodeId)
        }
      }
      const d: ActiveDrag = {
        kind: 'sidebar',
        ids,
        label,
        isGroup: ids.length === 1 && isGroup,
        regions,
        forbidden,
        listTop: listEl?.getBoundingClientRect().top ?? 0,
        listScroll: listEl?.scrollTop ?? 0,
        x,
        y,
      }
      dragRef.current = d
      setDrag(d)
      return regions
    }

    const activateTab = (wsId: string, id: string, x: number, y: number): TabRegion[] => {
      const barEl = document.querySelector<HTMLElement>(`[data-testid="tab-bar-${wsId}"]`)
      const regions: TabRegion[] = measureTabRegions(wsId)
      // The DISPLAY list (#104): the regions are measured off the rendered
      // bar (pinned first), so the drag's labels and dead-id filter read the
      // same order the user sees.
      const tabs = sortTabsPinnedFirst(
        stateRef.current.workspaces.find((w) => w.id === wsId)?.tabs ?? [],
      )
      const idx = tabs.findIndex((t) => t.id === id)
      // A drag started on a SELECTED tab moves the WHOLE selection (#106);
      // anywhere else it is a solo drag. Dead ids are dropped so the group
      // move never feeds ghosts into moveTabGroup.
      const sel = tabSelectionRef.current
      const ids =
        sel != null && sel.wsId === wsId && sel.ids.includes(id)
          ? sel.ids.filter((tid) => tabs.some((t) => t.id === tid))
          : [id]
      const label =
        ids.length > 1
          ? `${ids.length} tabs`
          : (tabs[idx]?.name ?? `Tab ${idx + 1}`)
      const d: ActiveDrag = {
        kind: 'tab',
        wsId,
        id,
        ids,
        label,
        regions,
        barLeft: barEl?.getBoundingClientRect().left ?? 0,
        barScroll: barEl?.scrollLeft ?? 0,
        x,
        y,
      }
      dragRef.current = d
      setDrag(d)
      return regions
    }

    const onPointerMove = (e: PointerEvent) => {
      const cand = dragCandidate.current
      if (cand == null) return
      // An active drag must never select text it travels over.
      if (dragActive.current) e.preventDefault()
      if (!dragActive.current) {
        // A wiggle is a click; past the threshold the drag goes live.
        if (Math.hypot(e.clientX - cand.x, e.clientY - cand.y) < THRESHOLD) return
        dragActive.current = true
        // Kill any text selection the press started and freeze selection for
        // the whole drag (WKWebView ignores pointermove preventDefault here).
        document.body.classList.add('is-dragging')
        window.getSelection()?.removeAllRanges()
        // First line position lands in THIS event — it must not wait for a
        // further move to appear.
        if (cand.kind === 'sidebar') {
          activateSidebar(cand.id, e.clientX, e.clientY)
          const seeded = dragRef.current
          if (seeded?.kind === 'sidebar') {
            applySidebarDrop(
              computeSidebarDrop(e.clientY, seeded.ids[0], seeded.regions, seeded.forbidden),
            )
          }
        } else {
          const regions = activateTab(cand.wsId as string, cand.id, e.clientX, e.clientY)
          const drop = computeTabDrop(e.clientX, regions)
          tabDropRef.current = drop
          setTabDrop(drop)
        }
        return
      }
      const d = dragRef.current
      if (d == null) return
      // The ghost pill follows the pointer continuously.
      if (ghostRef.current != null) {
        ghostRef.current.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 10}px)`
      }
      // Geometry refreshes on EVERY move (v1.8.1): a scroll, a hover-expand
      // or a resize all land between moves, and rects cached at activation
      // once sent the drop — and the line with it — to a layout that no
      // longer existed.
      if (d.kind === 'sidebar') {
        const regions = measureSidebarRegions()
        dragRef.current = { ...d, regions, x: e.clientX, y: e.clientY }
        applySidebarDrop(computeSidebarDrop(e.clientY, d.ids[0], regions, d.forbidden))
      } else {
        const regions = measureTabRegions(d.wsId)
        dragRef.current = { ...d, regions, x: e.clientX, y: e.clientY }
        const drop = computeTabDrop(e.clientX, regions)
        tabDropRef.current = drop
        setTabDrop(drop)
      }
    }

    const onPointerUp = () => {
      const cand = dragCandidate.current
      if (cand == null) return
      if (!dragActive.current) {
        // A plain click: nothing to commit, nothing to suppress.
        dragCandidate.current = null
        return
      }
      const d = dragRef.current
      if (d != null) {
        if (d.kind === 'sidebar') {
          const drop = sideDropRef.current
          // A rejected landing (#51: into the dragged group's own subtree)
          // commits nothing — moveNode would refuse it anyway, but the drop
          // decision is the single source of truth for the gesture. A drag
          // started on a selected row moves the WHOLE selection (#53).
          if (drop != null && !drop.rejected) {
            const parentId = drop.intoGroupId ?? drop.parentId
            persist(
              moveNodes(stateRef.current, d.ids, {
                parentId,
                ...(drop.intoGroupId == null && drop.beforeId != null
                  ? { beforeId: drop.beforeId }
                  : {}),
              }),
            )
            setSelectedIds([])
          }
        } else {
          const drop = tabDropRef.current
          const ws = stateRef.current.workspaces.find((w) => w.id === d.wsId)
          // The DISPLAY list (#104): the drop decision and the regions speak
          // display order (pinned first), so the sibling count must walk the
          // same list the bar renders — the model's clampToZones then guards
          // whatever lands where.
          const tabs = sortTabsPinnedFirst(ws?.tabs ?? [])
          // The insertion index into the POST-REMOVAL list (#106): every
          // non-dragged tab sitting BEFORE the drop sibling counts. For a
          // solo drag this reproduces moveTab's old "aim one slot earlier on
          // a forward move" arithmetic exactly; a landing ON a dragged tab
          // counts zero siblings past it, so the group settles in place.
          const dragged = new Set(d.ids)
          let newIndex = tabs.length - dragged.size
          if (drop?.beforeId != null) {
            let count = 0
            for (const t of tabs) {
              if (t.id === drop.beforeId) break
              if (!dragged.has(t.id)) count += 1
            }
            newIndex = count
          }
          persist(moveTabGroup(stateRef.current, d.wsId, d.ids, newIndex))
        }
      }
      clearDrag()
    }

    const onPointerCancel = () => {
      if (dragCandidate.current != null) clearDrag()
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragActive.current) clearDrag()
    }

    // A scroll that fires while a drag is LIVE (wheel over the list, a
    // grabbed scrollbar) moves the rows under a STATIONARY pointer — no
    // pointermove will follow on its own. Re-measure and re-target the drop
    // at the last pointer position (v1.8.1). Capture phase: scroll events
    // do not bubble.
    const onScroll = () => {
      const d = dragRef.current
      if (d == null || !dragActive.current) return
      if (d.kind === 'sidebar') {
        const listEl = listRef.current
        const regions = measureSidebarRegions()
        dragRef.current = {
          ...d,
          regions,
          listTop: listEl?.getBoundingClientRect().top ?? 0,
          listScroll: listEl?.scrollTop ?? 0,
        }
        setDrag(dragRef.current)
        applySidebarDrop(computeSidebarDrop(d.y, d.ids[0], regions, d.forbidden))
      } else {
        const barEl = document.querySelector<HTMLElement>(`[data-testid="tab-bar-${d.wsId}"]`)
        const regions = measureTabRegions(d.wsId)
        dragRef.current = {
          ...d,
          regions,
          barLeft: barEl?.getBoundingClientRect().left ?? 0,
          barScroll: barEl?.scrollLeft ?? 0,
        }
        setDrag(dragRef.current)
        const drop = computeTabDrop(d.x, regions)
        tabDropRef.current = drop
        setTabDrop(drop)
      }
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
      // A drag cut short by an unmount must not leave the body frozen.
      document.body.classList.remove('is-dragging')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Escape clears BOTH multi-selections (#53 sidebar, #106 tabs) — the same
  // key that cancels a live drag, one level up. Reads through the refs so
  // the listener never goes stale; a no-op while nothing is selected.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (tabSelectionRef.current != null) setTabSelection(null)
      if (selectedIdsRef.current.length > 0) {
        setSelectedIds(clearSelection())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // The tab selection clears on ANY plain press (#106, HITL 2026-10-17) —
  // the sidebar multi-select's convention (#53): one click anywhere drops
  // the whole selection. Tabs are excluded (their own onClick decides:
  // toggle / range / activate-and-clear) and so is the open context menu
  // (its batch items resolve FROM this state), and a press carrying the
  // multi-select modifier belongs to a pending toggle, not a clear.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      if (isMultiSelectModifier(e)) return
      const t = e.target
      if (!(t instanceof Element)) return
      if (t.closest('.tab') != null) return
      if (t.closest('.context-menu') != null) return
      if (tabSelectionRef.current != null) setTabSelection(null)
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [])
  // Native WebKit menu + right-press selection suppression (HITL): with the
  // terminal's hidden textarea now holding keyboard focus (the
  // switch-to-type handoff), WKWebView answers right-clicks with its OWN
  // text-editing menu (Look Up / Copy / …) and starts a DOM selection under
  // the pointer — stacked on top of umux's context menu. Both are stopped at
  // the window in the CAPTURE phase, before any element handler runs:
  // preventDefault kills the native menu without stopping propagation, so
  // umux's React menus still open exactly as before, and a right press can
  // no longer begin a text selection. Left-drag selection — including
  // xterm's own terminal selection — is untouched.
  useEffect(() => {
    const noNativeMenu = (e: MouseEvent) => e.preventDefault()
    const noRightSelection = (e: MouseEvent) => {
      if (e.button === 2) e.preventDefault()
    }
    window.addEventListener('contextmenu', noNativeMenu, true)
    window.addEventListener('mousedown', noRightSelection, true)
    return () => {
      window.removeEventListener('contextmenu', noNativeMenu, true)
      window.removeEventListener('mousedown', noRightSelection, true)
    }
  }, [])
  // Feature toggles (v0.2 Phase 3 / #27). Loaded from the Rust SettingsStore
  // on mount; every change is persisted immediately and takes effect live.
  // `muted` is derived from the notifications toggle — the bell button and
  // the Settings switch are one source of truth (supersedes v0.1's
  // session-only mute).
  const [settings, setSettings] = useState<Settings>(defaultSettings)
  // The docked-collapse gate (state declared with the docked split above):
  // only the docked placement ever folds the Local list away.
  const dockedLocalCollapsed =
    settings.agentsViewPlacement === 'docked' && localCollapsed
  // #152 (PO round 4): the switcher is a "docked"/"separate"-only affordance —
  // placement "off" hides the whole nav. A placement flip can strand
  // sidebarView on 'agents' (tab clicked while "separate", then the setting
  // changes) — clamp it back to Local so the sidebar always falls back to the
  // plain workspace list the pre-v2.0.0 app rendered.
  useEffect(() => {
    if (settings.agentsViewPlacement !== 'separate') setSidebarView('local')
  }, [settings.agentsViewPlacement])
  const [settingsOpen, setSettingsOpen] = useState(false)
  // The menus' deep link (v2.3.0, plan F2): which sub-view the dialog opens
  // at. Every open goes through openSettings (the keyboard path and the
  // header button pass no argument — 'main', exactly as before) and every
  // close resets it, so a deep link can never leak into the next open.
  const [settingsInitialView, setSettingsInitialView] = useState<'main' | 'shortcuts'>('main')
  const openSettings = (view: 'main' | 'shortcuts' = 'main') => {
    setSettingsInitialView(view)
    setSettingsOpen(true)
  }
  const closeSettings = () => {
    setSettingsInitialView('main')
    setSettingsOpen(false)
  }
  // The Settings dialog plays its exit animation through the popPresence
  // hold (v2.1.0 UX polish); the flag rides the `closing` prop.
  const settingsPop = usePopPresence(settingsOpen)
  // The command palette (v2.2.0, #175): opened by Ctrl+Shift+P through
  // dispatchShortcut (the keyboard path's semantics — one execution
  // story). The overlay plays its exit through the same parent-held
  // popPresence hold as the Settings dialog.
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const commandPalettePop = usePopPresence(commandPaletteOpen)
  // The installed app version (#107 / story 16): read ONCE through the
  // app's own version API and handed to the Settings dialog's updater row.
  // null = not resolved yet (or the API refused) — the row then renders
  // without the version, exactly as before.
  const [appVersion, setAppVersion] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    getVersion()
      .then((v) => {
        if (alive && typeof v === 'string' && v !== '') setAppVersion(v)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  // The one-time "What's new" card (#170): when the installed version differs
  // from the last-seen one (stored locally at every card dismissal), the card
  // shows ONCE after the update relaunch, and closing it records the new
  // version. First runs (nothing stored) and versions without notes stay
  // quiet — the whole decision matrix lives in whatsNew.ts, unit-tested.
  const [whatsNew, setWhatsNew] = useState<WhatsNewCheck | null>(null)
  useEffect(() => {
    let alive = true
    getVersion()
      .then((v) => {
        if (!alive || typeof v !== 'string' || v === '') return
        const lastSeen = window.localStorage.getItem(WHATS_NEW_STORAGE_KEY)
        const check = checkWhatsNew(v, lastSeen)
        if (check.show) setWhatsNew(check)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  const closeWhatsNew = () => {
    if (whatsNew != null) {
      window.localStorage.setItem(WHATS_NEW_STORAGE_KEY, whatsNew.version)
    }
    setWhatsNew(null)
  }
  // The detected-shell list (#77, v1.6.0). #78 extends this beyond the
  // Settings dialog: the tab-bar arrow must know the shell count at RENDER
  // time, so the probe now also runs ONCE at boot (the Settings-open refresh
  // stays, for a fresh list when the picker opens). A failed or missing
  // answer logs and leaves the list empty — the arrow-visibility rule then
  // hides the arrow, keeping the pre-#78 UI (no shell is ever assumed).
  const [detectedShells, setDetectedShells] = useState<ShellEntry[]>([])
  const refreshShells = useCallback(() => {
    const platform = isWindowsPlatform() ? 'windows' : 'unix'
    invoke<{ path: string; source: 'path' | 'etcShells' | 'loginShell' | 'registry' }[]>(
      'list_shells',
    )
      .then((probes) =>
        setDetectedShells(detectShells(platform, Array.isArray(probes) ? probes : [])),
      )
      .catch((e) => console.error('list_shells failed:', e))
  }, [])
  useEffect(() => {
    refreshShells()
  }, [refreshShells])
  useEffect(() => {
    if (!settingsOpen) return
    refreshShells()
  }, [settingsOpen, refreshShells])

  // --- umux Storestation (v1.7.0 phase 4 / #86) -------------------------------
  //
  // The Settings section's glue: a status probe refreshed when the dialog
  // opens (and after every toggle), the toggle flow, and the stop
  // confirmation. The toggle is pessimistic: the backend runs first
  // (spawn/connect on ON, graceful shutdown on OFF) and only a successful
  // answer persists the setting — a failed daemon spawn never leaves the
  // switch lying.
  type StorestationStatus = {
    enabled: boolean
    running: boolean
    version?: string
    sessions?: number
    attachedClients?: number
    // The version gate's last refusal (v1.7.6 P2, #102) — rendered as the
    // Storestation error card. Absent/null = nothing to report.
    gateError?: string | null
  }
  const [storestationStatus, setStorestationStatus] = useState<StorestationStatus | null>(null)
  // Set when a stop is requested while live sessions exist: the dialog
  // names the count, confirming proceeds, cancelling does nothing.
  const [storestationStopConfirm, setStorestationStopConfirm] = useState<number | null>(null)
  // The stop confirmation's popPresence hold (v2.1.0 UX polish); the frozen
  // count keeps the wording steady through the fade.
  const stopConfirmPop = usePopShown(storestationStopConfirm, (c) => c == null)
  const stopConfirmRender = stopConfirmPop.shown

  // --- umux Core (Always-On device, v1.7.5 phase 2 / #94) ---------------------
  //
  // The Core switch deliberately has NO settings.json entry: the daemon owns
  // the Core flag (it must survive daemon restarts with every window closed
  // — the plan's durable decision), so this glue only MIRRORS the daemon's
  // answer. Same pessimistic contract as the Storestation toggles: the op
  // must succeed before the mirror adopts it; a failure leaves the mirror
  // untouched and surfaces the error in the Core view (never silent).
  type CoreSessionView = {
    active: boolean
    endsAt: number | null
    remainingSecs: number | null
    lastEndedAt: number | null
    lastEndReason: 'expired' | 'stopped' | null
  }
  type CoreView = {
    enabled: boolean
    held: boolean
    instruction: string | null
    // The Core Session half (#114): the daemon reports it inside the same
    // core view; an older daemon (no session key) reads as no session.
    session?: CoreSessionView | null
  }
  const [coreMirror, setCoreMirror] = useState<CoreView | null>(null)
  const [coreError, setCoreError] = useState<string | null>(null)

  const refreshStorestationStatus = useCallback(() => {
    invoke<StorestationStatus & { core?: CoreView | null }>('storestation_status')
      .then((status) => {
        setStorestationStatus(status)
        // The Core mirror re-syncs with the daemon's truth on every probe:
        // this is what makes the switch "mirror the daemon-reported state"
        // when the dialog opens (a daemon that is gone = Core off, by
        // construction — the block dies with the daemon).
        setCoreMirror(status.core ?? null)
      })
      .catch((e) => console.error('storestation_status failed:', e))
  }, [])
  useEffect(() => {
    if (!settingsOpen) return
    refreshStorestationStatus()
  }, [settingsOpen, refreshStorestationStatus])

  const applyStorestation = useCallback(
    (next: boolean) => {
      invoke<StorestationStatus>('storestation_set_enabled', { enable: next })
        .then((status) => {
          setStorestationStatus(status)
          // Spread the CURRENT block (event-time ref, not a stale closure):
          // #89 added autostartEnabled to it, and applySettings merges
          // patches SHALLOWLY — replacing the block wholesale would reset
          // the other toggle.
          applySettings({
            storestation: { ...settingsRef.current.storestation, daemonEnabled: next },
          })
        })
        .catch((e) => {
          console.error('storestation_set_enabled failed:', e)
          // Reflect reality: the status line shows what actually happened.
          refreshStorestationStatus()
        })
    },
    // applySettings is stable in practice (a fresh closure per render is
    // harmless — the callback only runs at event time).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refreshStorestationStatus],
  )

  // The autostart toggle (#89, v1.7.0 phase 7): the backend installs or
  // removes the login mechanism FIRST; only a success persists the switch
  // (the same pessimistic contract as the daemon toggle). No daemon flow
  // rides along — autostart only decides what happens at the NEXT login.
  const applyStorestationAutostart = useCallback(
    (next: boolean) => {
      invoke<void>('storestation_set_autostart', { enable: next })
        .then(() => {
          applySettings({
            storestation: { ...settingsRef.current.storestation, autostartEnabled: next },
          })
        })
        .catch((e) => {
          console.error('storestation_set_autostart failed:', e)
        })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const handleStorestationToggle = useCallback(
    (next: boolean) => {
      if (next) {
        applyStorestation(true)
        return
      }
      // Stopping kills every daemon-owned session (story 110 semantics).
      // Live sessions make that a CONFIRMED stop, naming the count.
      const live = storestationStatusRef.current?.sessions ?? 0
      if (live > 0) {
        setStorestationStopConfirm(live)
        return
      }
      applyStorestation(false)
    },
    [applyStorestation],
  )
  const storestationStatusRef = useRef<StorestationStatus | null>(storestationStatus)
  storestationStatusRef.current = storestationStatus

  // The Core toggle (#94): one command on the Rust side — it spawns the
  // daemon when absent (Core's whole point: works with every window
  // closed), sends core.set, and answers the daemon's view. Pessimistic:
  // the mirror adopts the answer ONLY on success; a failure sets the error
  // the Core view renders and re-syncs with reality.
  const applyCoreToggle = useCallback(
    (next: boolean) => {
      setCoreError(null)
      invoke<CoreView>('core_set_enabled', { enable: next })
        .then((view) => {
          setCoreMirror(view)
          refreshStorestationStatus()
        })
        .catch((e) => {
          console.error('core_set_enabled failed:', e)
          setCoreError(typeof e === 'string' ? e : String(e))
          refreshStorestationStatus()
        })
    },
    [refreshStorestationStatus],
  )

  // The Core Session controls (#114): the SAME daemon ops the CLI drives
  // (`core.session.start|extend|stop` — one source of truth), the same
  // pessimistic mirror as the Core toggle. A refusal (Core ON, the 24 h
  // cap) surfaces as the section's error, never silence.
  const applySessionOp = useCallback(
    (
      command: 'core_session_start' | 'core_session_extend' | 'core_session_stop',
      durationSecs?: number,
    ) => {
      setCoreError(null)
      const params: Record<string, unknown> =
        durationSecs != null ? { durationSecs } : {}
      invoke<CoreView>(command, params)
        .then((view) => {
          setCoreMirror(view)
          refreshStorestationStatus()
        })
        .catch((e) => {
          console.error(`${command} failed:`, e)
          setCoreError(typeof e === 'string' ? e : String(e))
          refreshStorestationStatus()
        })
    },
    [refreshStorestationStatus],
  )

  // Latest settings for event-time readers (the window-close and interval
  // effects hold first-render closures; they must read current values).
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  // --- Tab branch labels (v1.0 Phase 14 / #41) ------------------------------
  //
  // PULL-only refresh (no timers, no filesystem watching): when workspace
  // STATE changes via a UI event — tab set change, focused-panel change,
  // configured directory change — recompute which directory speaks for each
  // tab and resolve that batch in ONE invoke. Answers cache by DIRECTORY
  // (two tabs on the same repo share an entry), and an unchanged directory
  // signature skips the round-trip entirely. A failed call only logs: a
  // missing label beats a broken sidebar (the row stays clean).
  const [branchLabels, setBranchLabels] = useState<Record<string, string>>({})
  const branchLabelsRef = useRef(branchLabels)
  branchLabelsRef.current = branchLabels
  const dirsSigRef = useRef('')
  useEffect(() => {
    const dirs = branchQueryDirs(state, settingsRef.current.sessionRestoreEnabled)
    // JSON (never a joined string): Windows paths may contain spaces, so any
    // single-character separator could collide two different dir sets.
    const sig = JSON.stringify(dirs)
    if (sig === dirsSigRef.current) return
    dirsSigRef.current = sig
    if (dirs.length === 0) return
    void invoke<Array<{ dir: string; branch: string | null }>>('git_branches', { dirs })
      .then((answers) => {
        // Boundary check: anything but the expected array takes the same
        // logged-skip path as a rejected invoke — never a render crash.
        if (!Array.isArray(answers)) {
          throw new Error('malformed git_branches payload')
        }
        setBranchLabels((prev) => applyBranchAnswers(prev, answers))
      })
      .catch((e) => console.error('git_branches failed:', e))
  }, [state, settings])

  // --- Listening-ports tooltip (v1.0 Phase 15 / #42; round 2 same day) -----
  //
  // PULL-only on hover of a TAB row (one tab's ports) or a WORKSPACE row in
  // the sidebar (the UNION of all its tabs' ports — one batch invoke, the
  // backend already takes many tabs). No timer, no query while nothing is
  // hovered. The result replaces the native title on tab rows — two
  // competing tooltips would be noise. The tooltip is ENTERABLE (round 2):
  // leaving the row starts a short grace close, and moving onto the tooltip
  // cancels it, so the ports stay reachable — and each port is a button that
  // copies its http://localhost URL (same navigator.clipboard path the
  // terminal copy shortcut uses). A failed/stale answer just doesn't render:
  // a tooltip is metadata, never a modal error. A row with no live LOCAL
  // shells answers instantly without a round-trip.
  const [portsTip, setPortsTip] = useState<{
    left: number
    top: number
    key: string
    ports: number[] | null
  } | null>(null)
  // The tooltip's popPresence hold (v2.1.0 UX polish): the last answered tip
  // stays visible through its `.is-closing` fade.
  const portsTipPop = usePopShown(portsTip, (t) => t == null || t.ports === null)
  const portsTipRender = portsTipPop.shown
  const portsSeq = useRef(0)
  const portsCloseTimer = useRef<number | null>(null)
  // The live context menu element, when one is rendered — the tooltip reads
  // its rect to anchor BELOW the menu (see openPortsTip).
  const menuRef = useRef<HTMLDivElement | null>(null)
  const holdPortsTip = () => {
    if (portsCloseTimer.current != null) {
      window.clearTimeout(portsCloseTimer.current)
      portsCloseTimer.current = null
    }
  }
  const openPortsTip = (
    e: ReactMouseEvent,
    key: string,
    groups: Array<{ id: string; layout: LayoutNode }>,
    // 'below' suits tab rows (bar across the top); workspace rows sit in
    // the sidebar, so their tooltip anchors at the row's TOP and juts RIGHT
    // into the terminal area at the sidebar's wall (round 3, HITL).
    side: 'below' | 'right' = 'below',
  ) => {
    // #43: the Settings switch gates the whole feature — hover does nothing
    // when it is off (no pull, no tooltip).
    if (!settings.portsTooltipEnabled) return
    holdPortsTip() // hopping straight to another row must not eat the tip
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const request = ++portsSeq.current
    // #43 round 2 (HITL): openMenu dismisses a live tip, but re-hovering a
    // row while the menu is still open re-arms one — and that tip may only
    // live BELOW the menu, never over its items. So while a menu is on
    // screen, the anchor moves to the menu's bottom edge.
    const menuRect = menuRef.current?.getBoundingClientRect()
    const anchor =
      menu != null && menuRect != null
        ? { left: menuRect.left, top: menuRect.bottom + 6 }
        : side === 'right'
          ? { left: rect.right + 6, top: rect.top }
          : { left: rect.left, top: rect.bottom + 6 }
    setPortsTip({ ...anchor, key, ports: null })
    const queries = groups
      .map((t) => ({ tabId: t.id, ptyIds: localPtyIds(leafIds(t.layout), ptyIdsRef.current) }))
      .filter((q) => q.ptyIds.length > 0)
    if (queries.length === 0) {
      setPortsTip((tip) => (tip && tip.key === key ? { ...tip, ports: [] } : tip))
      return
    }
    void invoke<Array<{ tabId: string; ports: number[] }>>('tab_ports', {
      tabs: queries,
    })
      .then((answers) => {
        if (request !== portsSeq.current) return // superseded / closed
        if (!Array.isArray(answers)) throw new Error('malformed tab_ports payload')
        const ports = unionPorts(
          answers.map((a) => (Array.isArray(a?.ports) ? a.ports : [])),
        )
        setPortsTip((tip) => (tip && tip.key === key ? { ...tip, ports } : tip))
      })
      .catch((err) => console.error('tab_ports failed:', err))
  }
  const closePortsTip = () => {
    // Grace window: enough time to cross the gap row→tooltip; entering the
    // tooltip cancels this, leaving the tooltip schedules it again.
    holdPortsTip()
    portsCloseTimer.current = window.setTimeout(() => {
      portsCloseTimer.current = null
      portsSeq.current += 1
      setPortsTip(null)
    }, 150)
  }
  // Issue #72: a port click now OPENS http://localhost:{port} in the system
  // browser (opener plugin) AND still copies the URL — every port opens, no
  // protocol detection (PO decision 2026-09-01). A failed open never eats
  // the copy: both paths report to the console, neither blocks the other.
  const openPort = (port: number) => {
    const url = `http://localhost:${port}`
    void openUrl(url).catch((err: unknown) =>
      console.error('open port failed:', err),
    )
    void navigator.clipboard
      ?.writeText(url)
      .catch((err) => console.error('copy port failed:', err))
  }

  // The "+" dropdown closes on any pointer press outside of it (its own
  // toggle and its two items handle themselves).
  useEffect(() => {
    if (!createMenuOpen) return
    const close = (e: PointerEvent) => {
      if (
        createMenuRef.current != null &&
        e.target instanceof Node &&
        createMenuRef.current.contains(e.target)
      ) {
        return
      }
      setCreateMenuOpen(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [createMenuOpen])

  // Config fallback warning (Phase 18 / #19, AC3). Set when the backend emits
  // `config_fallback` (corrupt/unreadable config -> defaults), so the downgrade
  // is surfaced instead of silent. Dismissible; cleared on dismiss.
  const [fallbackMessage, setFallbackMessage] = useState<string | null>(null)

  // Boot skeletons (quickupdate 2026-11-18, cold-start polish): false until
  // load_workspaces/load_settings resolve — the sidebar flashes placeholder
  // rows instead of an empty rail for those fractions of a second.
  const [booted, setBooted] = useState(false)

  // Boot (#27 + #29): workspaces and settings load TOGETHER, and panels mount
  // only after both resolve — the session-restore toggle decides whether a
  // restored panel receives its saved cwd at PTY-open time (the surface
  // consumes cwd once, at mount), so it must be known before the first mount.
  // (The splash handoff left with quickupdate 2026-11-18: the window is
  // visible from process start; this effect only sequences the panel mount.)
  useEffect(() => {
    void Promise.all([
      invoke<{
        workspaces: Workspace[]
        groups: Group[]
        order: string[]
      }>('load_workspaces').catch(() => ({
        workspaces: [] as Workspace[],
        groups: [] as Group[],
        order: [] as string[],
      })),
      invoke<Settings>('load_settings').catch(() => defaultSettings),
    ]).then(([data, rawSettings]) => {
      setSettings(coerceSettings(rawSettings))
      // bootState keeps each workspace's persisted layout tree (v0.2 / #25 —
      // the split layout round-trips through restart) and seeds a fresh single
      // leaf for pre-v0.2 configs that have none. It also takes the sidebar
      // tree (#48): groups + the shared order; a pre-groups config carries
      // neither and loads flat. Every defined workspace starts open with its
      // first panel focused.
      setState(
        bootState(
          data.workspaces ?? [],
          defaultGenId,
          data.groups ?? [],
          data.order ?? [],
        ),
      )
      // Boot is done — the skeletons give way to the real tree (or to the
      // onboarding empty state on a fresh store).
      setBooted(true)
    })
  }, [])

  /// Apply a settings patch (v0.2 Phase 3 / #27): update local state, persist
  /// to settings.json, and — when the notifications toggle moved — flip the
  /// backend runtime flag every panel's notification thread reads. The change
  /// is live everywhere with no restart.
  const applySettings = (patch: Partial<Settings>) => {
    // Merge against the EVENT-TIME settings (the ref), never this render's
    // closure: memoized callers (the Storestation toggles' useCallback)
    // hold the mount-time applySettings forever, and a closure merge would
    // silently revert every setting changed since that render (HITL
    // 2026-10-17: flipping Storestation reset agent-status + tab-folders to
    // their boot values).
    const next = { ...settingsRef.current, ...patch }
    setSettings(next)
    invoke('save_settings', { settings: next }).catch((e) =>
      console.error('save_settings failed:', e),
    )
    if (patch.notificationsEnabled !== undefined) {
      void invoke('set_notifications_muted', {
        muted: !patch.notificationsEnabled,
      })
    }
    // #43: switching the ports tooltip OFF while one is on screen closes it
    // immediately — a live tip must not outlive its toggle.
    if (patch.portsTooltipEnabled === false) {
      portsSeq.current += 1
      holdPortsTip()
      setPortsTip(null)
    }
  }

  // Quickupdate 2026-09-12: the dragged sidebar width persists in
  // settings.json — load_settings seeds the drag state once the boot fetch
  // resolves. (Placed here because `settings` is declared above; the drag
  // handlers reference applySettings, a later binding, only at event time.)
  useEffect(() => {
    setSidebarWidth(settings.sidebarWidth)
  }, [settings.sidebarWidth])

  // Accent (#139, v2.1.0): the setting paints the ROOT custom properties —
  // --accent, --accent-soft (.14), --accent-line (.55) and the
  // luminance-chosen --on-accent — so every accent surface follows
  // immediately; 'default' removes the overrides and the stylesheet's blue
  // rules again. Colored items keep precedence with no per-component work
  // (their local custom properties outrank the root ones).
  useEffect(() => {
    applyAccentVars(document.documentElement.style, settings.accent)
  }, [settings.accent])

  // Background (#166, v2.1.0 PO round 3): the setting tints the WHOLE
  // surface family (--bg-app / --bg-sidebar / hovers / wells / elevated) —
  // a low-alpha blend toward the picked color, applied live like the
  // accent; 'default' removes the overrides and today's dark look stands.
  // INDEPENDENT of the accent effect above: two settings, two palettes, two
  // effects (a bg pick never touches the accent vars and vice versa).
  useEffect(() => {
    applyBgVars(document.documentElement.style, settings.bg)
  }, [settings.bg])

  // The docked Agents View split seeds from the same settings fetch (F5):
  // null = the CSS default height.
  useEffect(() => {
    setAgentsSplitHeight(settings.agentsViewSplitHeight)
  }, [settings.agentsViewSplitHeight])

  // Ref-stable applySettings for DEFERRED saves: a timeout closure must
  // merge into the LATEST settings, never the render that scheduled it (a
  // toggle made inside the debounce window would otherwise be clobbered).
  const applySettingsRef = useRef(applySettings)
  applySettingsRef.current = applySettings

  // Quickupdate round 3 — belt and suspenders: the drag-end save depends on
  // pointerup reaching the handle (a HITL run on macOS/WKWebView saw the
  // width visual change but never persist). This watcher persists from the
  // STATE instead: any width the user actually SAW is saved ~400ms after
  // the last move, whatever the pointer events did. Widths equal to the
  // saved one (boot restore, drag back) never write; an immediate drag-end
  // save re-runs this effect and cancels the pending debounce, so a normal
  // drag still writes exactly once.
  useEffect(() => {
    if (sidebarWidth == null || sidebarWidth === settings.sidebarWidth) return
    const t = window.setTimeout(() => {
      applySettingsRef.current({ sidebarWidth })
    }, 400)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarWidth, settings.sidebarWidth])

  // The Settings footnote's settings.json mention is a LINK: clicking it
  // opens the file with the platform's default editor (backend command).
  // Fire-and-forget: a failure only logs — the dialog stays usable.
  const openSettingsFile = () => {
    void invoke('open_settings_file').catch((e) =>
      console.error('open_settings_file failed:', e),
    )
  }

  // Factory reset (#74): wipe every umux state file (workspaces.json +
  // settings.json), then relaunch first-run clean. The relaunch is the user-
  // visible half — a failed wipe surfaces in the console but never leaves a
  // half-deleted store, because the reset removes whole files only.
  const resetAllAndRelaunch = () => {
    void invoke('reset_all')
      .then(() => relaunch())
      .catch((e) => console.error('reset_all failed:', e))
  }

  // --- App updates (issue #66) -----------------------------------------------
  // GitHub Releases is the ONLY source (zero-cost policy); the flows live in
  // updater.ts, the plugin in Rust. The startup check is deliberately QUIET:
  // offline, a release without latest.json, or an unconfigured pubkey never
  // surface at boot — only a FOUND update becomes visible (the banner). The
  // Settings row shows the same state machine, including its error states.
  const [updateState, setUpdateState] = useState<UpdateState>({ kind: 'idle' })
  // The plugin's Update handle survives between check and install; null means
  // nothing was found yet (and keeps the banner hidden even in error states).
  const [updateResource, setUpdateResource] = useState<UpdateResource | null>(null)
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false)

  const settleCheck = (result: { state: UpdateState; update: UpdateResource | null }) => {
    setUpdateResource(result.update)
    setUpdateState(result.state)
  }

  const checkForUpdates = () => {
    setUpdateState({ kind: 'checking' })
    runCheck(defaultUpdaterApi)
      .then(settleCheck)
      .catch((e) =>
        setUpdateState(
          e instanceof UpdateFlowError
            ? e.state
            : { kind: 'error', errorKind: 'unknown', message: String(e) },
        ),
      )
  }

  const installUpdate = () => {
    if (updateResource == null) return
    setUpdateState({ kind: 'downloading', received: 0, total: null })
    runInstall(defaultUpdaterApi, updateResource, (received, total) =>
      setUpdateState({ kind: 'downloading', received, total }),
    )
      .then(() => {
        // One click = download + apply + relaunch; the new process takes over
        // after the updater swaps the bundle.
        defaultUpdaterApi.relaunch()
      })
      .catch((e) =>
        setUpdateState(
          e instanceof UpdateFlowError
            ? e.state
            : { kind: 'error', errorKind: 'unknown', message: String(e) },
        ),
      )
  }

  // The quiet startup check (#66): one fire-and-forget probe after boot. Only
  // a FOUND update becomes visible (the banner); every error — offline, no
  // latest.json, unconfigured pubkey — stays invisible here, while the same
  // probe run from Settings reports its state honestly.
  useEffect(() => {
    runCheck(defaultUpdaterApi)
      .then((result) => {
        if (result.update != null) {
          setUpdateResource(result.update)
          setUpdateState(result.state)
        }
      })
      .catch(() => {
        // Quiet at boot, by design.
      })
  }, [])

  // --- cmux import wizard (#59, HITL rework 2026-08-30) -----------------------
  // Settings → Import opens the import wizard dialog (ImportWizardDialog):
  // scan (read-only) → choose categories with a LIVE preview → apply. The
  // shell's glue is exactly two things: the read-only source read, and the
  // persist for Apply — which ALSO closes the Settings dialog (PO call:
  // Apply = done, straight back to the app; the imported rows in the
  // sidebar are the confirmation).
  const [wizardOpen, setWizardOpen] = useState(false)
  // The import/export wizard plays its exit animation through the
  // popPresence hold (v2.1.0 UX polish); the flag rides the `closing` prop.
  const wizardPop = usePopPresence(wizardOpen)
  const readWizardSources = () =>
    invoke<{ config: string | null; session: string | null }>('read_cmux_import_sources')
  const applyWizardState = (planned: WorkspaceState) => {
    persist(planned)
    closeSettings()
  }

  // --- Desktop↔Terminal transfer wizard (#80 UI, REWORKED 2026-11-22) --------
  // Settings → Import → "from Terminal" / "to Terminal": both open the SAME
  // wizard the cmux import uses. The merge itself stays in ONE place —
  // store_core::transfer::merge_states, the implementation the CLI rides —
  // behind the preview command, which returns the FULL planned tree plus the
  // display rows; Apply lands exactly the previewed state. Import adopts the
  // planned tree through the app's normal save path (the app stays the
  // single writer of its own store); export hands the planned tree to the
  // backend, which writes the TERM store (it has no live owner). A failed
  // scan, preview or export shows the wizard's failure state — never
  // silence.
  type TransferWizardKind = 'cmux' | 'herdr' | 'transfer-import' | 'transfer-export'
  const [wizardKind, setWizardKind] = useState<TransferWizardKind>('cmux')

  const transferWizardSource = (
    direction: 'import' | 'export',
  ): ImportWizardSource<TransferSourceState> => ({
    title: direction === 'import' ? 'Import from Terminal' : 'Export to Terminal',
    scanningText:
      direction === 'import' ? 'Scanning umux Terminal…' : "Reading this app's layouts…",
    emptyText:
      direction === 'import'
        ? 'Nothing to import — umux Terminal has no workspaces yet.'
        : 'Nothing to export — this app has no workspaces yet.',
    failureLabel: direction === 'import' ? 'Import' : 'Export',
    scan: async () => {
      // Read-only: the OTHER store's raw doc (serde camelCase — the same
      // shapes as here, minus the runtime-only records). groups/order are
      // `skip_serializing_if` on the Rust side — absent keys normalize to
      // empty.
      const doc = await invoke<TransferSourceState>('workspaces_transfer_read', {
        direction,
      })
      const workspaces = doc.workspaces ?? []
      const groups = doc.groups ?? []
      return workspaces.length === 0 && groups.length === 0
        ? { kind: 'empty' }
        : {
            kind: 'ready',
            selectable: { workspaces, groups, order: doc.order ?? [] },
          }
    },
    preview: async (doc, scope) => {
      const out = await invoke<{
        state: WorkspaceState
        workspaces: ImportPreview['workspaces']
        groups: ImportPreviewGroup[]
      }>('workspaces_transfer_preview', {
        direction,
        source: scopeWorkspaceState(doc, scope),
      })
      // `state` is the persisted subset (no runtime records, and the empty
      // collections may be absent keys) — persist() below writes only the
      // three persisted collections, so normalize here.
      return {
        planned: {
          ...out.state,
          groups: out.state.groups ?? [],
          order: out.state.order ?? [],
        },
        workspaces: out.workspaces ?? [],
        groups: out.groups ?? [],
      }
    },
    apply: async (planned) => {
      if (direction === 'import') {
        // The planned tree rides the app's normal save path — but it is a
        // PERSISTED doc (no runtime records), so the three collections merge
        // into the live state and the runtime records (openIds, active…)
        // survive untouched: imported workspaces stay CLOSED until opened.
        applyWizardState({
          ...stateRef.current,
          workspaces: planned.workspaces,
          groups: planned.groups,
          order: planned.order,
        })
        return
      }
      await invoke('workspaces_transfer_export', { planned })
      // Export is done: the result lands in umux Terminal, not the sidebar.
      closeSettings()
    },
    onClose: () => setWizardOpen(false),
  })

  // "to file (.json)" (PO round 2, 2026-11-22): ONE invoke, no wizard — the
  // backend writes the whole persisted layout doc as pretty JSON into the
  // user's Downloads folder. The outcome mirrors back into the Settings row
  // (the written path is the confirmation; a refusal is never silent), and
  // a busy marker disables the item so two writes never race. The
  // "Exported to…" line is EPHEMERAL — PO call, 2026-11-22: it clears itself
  // after 7 seconds (a busy/error line stays until the next attempt).
  const [exportStatus, setExportStatus] = useState<{
    kind: 'busy' | 'info' | 'error'
    text: string
  } | null>(null)
  const exportTimerRef = useRef<number | null>(null)
  const runExportFile = () => {
    if (exportTimerRef.current != null) {
      clearTimeout(exportTimerRef.current)
      exportTimerRef.current = null
    }
    setExportStatus({ kind: 'busy', text: 'Writing the layouts file…' })
    invoke<{ path: string }>('workspaces_export_file')
      .then((out) => {
        setExportStatus({ kind: 'info', text: `Exported to ${out.path}` })
        exportTimerRef.current = window.setTimeout(() => {
          exportTimerRef.current = null
          setExportStatus(null)
        }, 7000)
      })
      .catch((e) => setExportStatus({ kind: 'error', text: String(e) }))
  }

  const muted = !settings.notificationsEnabled

  // Surface a config fallback as a visible warning (AC3). The backend emits
  // `config_fallback` from `load_workspaces` only when the config was corrupt
  // or unreadable; a normal first run (missing file) stays silent.
  useEffect(() => {
    const unlistenP = listen<{ message: string }>('config_fallback', (event) => {
      setFallbackMessage(event.payload.message)
    })
    return () => {
      void unlistenP.then((fn) => fn())
    }
  }, [])

  // Persist the session BEFORE the window goes away (v0.2 Phase 5 / #29):
  // intercept the close request, await a cwd snapshot + save, then destroy
  // the window (destroy bypasses this listener, so there is no loop). The
  // whole detour is one invoke round-trip — imperceptible on quit. All state
  // access goes through refs, so the first render's closure stays valid.
  useEffect(() => {
    let handled = false
    const unlistenP = getCurrentWindow().onCloseRequested(async (event) => {
      if (handled) return
      handled = true
      event.preventDefault()
      try {
        await snapshotAndPersist()
      } finally {
        // A denied destroy (#57: the allow-destroy capability was missing, so
        // the prevented close silently became "X does nothing") must reach the
        // console — the same rule persist() follows for a rejected save.
        void getCurrentWindow()
          .destroy()
          .catch((e) => console.error('window destroy failed:', e))
      }
    })
    return () => {
      void unlistenP.then((fn) => fn())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Periodic cwd snapshot (#29 HITL follow-up): quitting through paths that
  // never fire onCloseRequested — Ctrl+C on `tauri dev`, Cmd+Q's app-level
  // termination, a crash, a kill — must not lose the session either. One
  // quiet tick every 20s bounds the loss to the last few seconds of `cd`s;
  // snapshotAndPersist skips the disk write entirely when nothing moved, so
  // the steady-state cost is just the (cheap) cwd reads.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void snapshotAndPersist()
    }, 20_000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Shell-announced cwd (quickupdate 2026-09-13, the Windows live-folder fix):
  // the injected PowerShell/cmd prompt hooks emit `OSC 9;9;<cwd>` per prompt
  // render; the backend parser surfaces it and relays it here as `pty_cwd`.
  // Folding it into state makes the sidebar's folder lines / branch labels
  // follow `cd` INSTANTLY, ahead of the 20 s periodic snapshot (whose PEB
  // reads stay the safety net for shells without a hook). SSH panels are
  // skipped — a remote path is not a local workingDirectory — and with
  // session restore off there is no cwd tracking at all (the same #27 rule
  // snapshotAndPersist follows). Refs only, so the first render's closure
  // stays valid for the app's lifetime.
  useEffect(() => {
    const unlistenP = listen<{ id: number; cwd: string }>('pty_cwd', (event) => {
      if (!settingsRef.current.sessionRestoreEnabled) return
      const { id, cwd } = event.payload
      for (const [panelId, entry] of ptyIdsRef.current) {
        if (entry.kind === 'local' && entry.id === id) {
          setState((prev) => upsertPanelCwd(prev, panelId, cwd))
          return
        }
      }
    })
    return () => {
      void unlistenP.then((fn) => fn())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The bell button and the Settings notifications toggle are the same switch
  // (one persisted source of truth) — flipping either routes through
  // applySettings so settings.json and the backend flag never disagree.
  const toggleMute = () => {
    applySettings({ notificationsEnabled: muted ? true : false })
  }

  // Close the context menu on any click outside it — unless it just opened
  // (see menuOpenedAtRef): the opening gesture's own trailing click/contextmenu
  // events would otherwise close the menu in the same instant. Clicks INSIDE
  // the menu are ignored here too: React's stopPropagation never reaches the
  // window listener (it only prunes the synthetic tree), so a native click on
  // "Move to group…" — which must SWAP the menu for the picker, not close it
  // — used to tear the whole menu down immediately (#49 round 2).
  useEffect(() => {
    if (menu == null) return
    const close = (e: MouseEvent) => {
      if (Date.now() - menuOpenedAtRef.current < 300) return
      if (
        menuRef.current != null &&
        e.target instanceof Node &&
        menuRef.current.contains(e.target)
      ) {
        return
      }
      setMenu(null)
    }
    window.addEventListener('click', close)
    window.addEventListener('contextmenu', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('contextmenu', close)
    }
  }, [menu])

  const persist = (next: WorkspaceState) => {
    setState(next)
    // A rejected save must at least reach the console — a silent one once hid
    // an argument-name mismatch for an entire release (nothing persisted).
    // The tree rides along since #48: groups + the shared display order are
    // persisted beside the workspace definitions.
    invoke('save_workspaces', {
      workspaces: next.workspaces,
      groups: next.groups,
      order: next.order,
    }).catch((e) => console.error('save_workspaces failed:', e))
  }

  // --- "+ New tab" per-tab shell dropdown (#78, v1.6.0) ----------------------
  //
  // Which workspace's tab-bar shell menu is open (each workspace renders its
  // own bar). The picked shell is PERSISTED on the tab itself (HITL decision
  // 2026-09-10, superseding #78's original in-memory-only note: session
  // restore must bring a tab back in ITS shell — Adam lost an Ubuntu tab to
  // the Settings default on restart). A tab without a shell follows the
  // Settings default.
  const [shellMenuWsId, setShellMenuWsId] = useState<string | null>(null)
  // The per-row shell dropdown's popPresence hold (v2.1.0 UX polish): the
  // menus render inside the workspace map, so the hold rides an id — the
  // closing row keeps its id (frozen) while the animation plays.
  const shellMenuLastIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (shellMenuWsId != null) shellMenuLastIdRef.current = shellMenuWsId
  }, [shellMenuWsId])
  const shellMenuPop = usePopPresence(shellMenuWsId != null)
  const shellMenuRenderId = shellMenuPop.mounted
    ? (shellMenuWsId ?? shellMenuLastIdRef.current)
    : null
  // Viewport coordinates for the open menu: the tab bar has overflow-x: auto
  // (scrollable tab lists), which CLIPS anything dropping below it — an
  // absolutely-positioned dropdown inside the bar is invisible (HITL round
  // 2026-09-10). Fixed positioning measured from the arrow button escapes
  // the clipping, the same way the right-click context menu does.
  const [shellMenuPos, setShellMenuPos] = useState({ top: 0, left: 0 })
  const tabShellMenuRef = useRef<HTMLDivElement | null>(null)
  // Closes on any pointer press outside the open menu (the same rule the
  // header "+" dropdown follows).
  useEffect(() => {
    if (shellMenuWsId == null) return
    const close = (e: PointerEvent) => {
      if (
        tabShellMenuRef.current != null &&
        e.target instanceof Node &&
        tabShellMenuRef.current.contains(e.target)
      ) {
        return
      }
      setShellMenuWsId(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [shellMenuWsId])
  // One new LOCAL tab in the picked shell: addTab stays the single creation
  // path (naming, layout, restore semantics untouched) and the shell rides
  // the persisted tab — every panel the tab spawns (now and after a
  // restart) opens through it.
  const addTabInShell = (wsId: string, shell: string) => {
    persist(addTab(stateRef.current, wsId, undefined, shell, {
      // New tab starts in the tab-I-was-on's folder (quickupdate 2026-09-13);
      // gated on session restore like every cwd path (#27).
      inheritCwd: settingsRef.current.sessionRestoreEnabled,
    }))
  }

  // --- Session snapshot (v0.2 Phase 5 / #29) ---------------------------------
  //
  // Reads every live local shell's cwd from the backend (one invoke) and
  // merges it into the persisted panels[] entries, then saves. Called for
  // freshness after layout changes (split / closes) and — critically — on
  // window close, where awaiting it guarantees the snapshot is on disk
  // before the process exits. Remote panels are not queried: the remote cwd
  // is not visible locally (OSC-only policy), so their entry keeps the last
  // known value. A failed read leaves the stored cwd untouched (fallback to
  // v0.1 behavior, never a crash).
  const snapshotAndPersist = async () => {
    // Session-restore toggle off = do not snapshot (#27 HITL follow-up): no
    // cwd reads, no writes — shells just start in the default directory.
    if (!settingsRef.current.sessionRestoreEnabled) return
    const st = stateRef.current
    const queries: Array<{ panelId: string; ptyId: number }> = []
    for (const ws of st.workspaces) {
      if (!st.openIds.includes(ws.id)) continue
      for (const pid of panelIdsOf(st, ws.id)) {
        const entry = ptyIdsRef.current.get(pid)
        if (entry != null && entry.kind === 'local') {
          queries.push({ panelId: pid, ptyId: entry.id })
        }
      }
    }
    let cwds: Array<[string, string]> = []
    if (queries.length > 0) {
      try {
        const answers = await invoke<Array<{ panelId: string; cwd: string | null }>>(
          'panel_cwds',
          { panels: queries },
        )
        cwds = answers
          .filter((a) => a.cwd != null)
          .map((a) => [a.panelId, a.cwd as string] as [string, string])
      } catch (e) {
        console.error('panel_cwds failed:', e)
      }
    }
    // Nothing learned (no live local panels, or every read failed): touching
    // state here would only re-write what the triggering persist already
    // saved — and a synchronous re-render from a pre-persist snapshot would
    // actively revert the layout change. Leave state and file alone.
    if (cwds.length === 0) return
    // Race-proof render: the upserts go in as a FUNCTIONAL update, so React
    // applies them onto whatever state is current when it processes them. A
    // whole-state setState from a base read mid-invoke could revert a layout
    // change that landed in the meantime (same class of bug as the focus
    // yank fixed above); the keyed upserts are safe to replay on any state.
    setState((prev) => {
      let next = prev
      for (const [pid, cwd] of cwds) next = upsertPanelCwd(next, pid, cwd)
      return next
    })
    // The file gets the same keyed upserts applied to the freshest committed
    // state. Any later persist already includes them (they are in state by
    // then), so last-write-wins between concurrent saves never loses the
    // snapshot. Awaited so the window-close path quits only after the write.
    // When every upsert no-ops (nothing moved — the common case on the
    // periodic tick), merged IS the base: skip the write entirely.
    let merged = stateRef.current
    for (const [pid, cwd] of cwds) merged = upsertPanelCwd(merged, pid, cwd)
    if (merged === stateRef.current) return
    await invoke('save_workspaces', {
      workspaces: merged.workspaces,
      groups: merged.groups,
      order: merged.order,
    }).catch((e) => {
      console.error('save_workspaces failed:', e)
      return undefined
    })
  }

  // --- Keyboard shortcuts (Phase 11 / #12, story 33) -----------------------
  //
  // A window-level keydown listener in the CAPTURE phase so umux sees the key
  // before xterm's hidden textarea does — otherwise the shell would swallow
  // our combos. matchShortcut returns null for anything that isn't one of our
  // Ctrl+Shift combos (and while editing text), so plain shell shortcuts
  // (Ctrl+C/D/Z/...) fall through untouched (AC3). The effect re-binds on
  // every state change so the dispatchers always see fresh state.
  const defaultWorkspaceName = (s: WorkspaceState): string => {
    const taken = new Set(s.workspaces.map((w) => w.name))
    let n = s.workspaces.length + 1
    let name = `Workspace ${n}`
    while (taken.has(name)) name = `Workspace ${++n}`
    return name
  }

  const cycleWorkspace = (dir: 1 | -1): WorkspaceState => {
    const ids = state.workspaces.map((w) => w.id)
    if (ids.length < 2) return state
    const idx = state.activeId != null ? ids.indexOf(state.activeId) : -1
    const nextIdx = (idx + dir + ids.length) % ids.length
    return openWorkspace(state, ids[nextIdx])
  }

  // Land on a panel (#57, v2.0.0 / plan F2): the shared navigation routine —
  // expand collapsed groups, activate + open the workspace, activate the
  // tab, focus the panel — composed by the pure navigator over the SAME ops
  // the sidebar's own gestures use. Landing VIEWED the panel, so its unread
  // marker clears (F1's model; the viewed-reconciliation effect would catch
  // it one render later — this makes the clear immediate). Unknown panels
  // navigate nowhere; an already-active panel is a no-op jump that still
  // clears (the click that landed here counts as viewing).
  const jumpToPanel = (panelId: string) => {
    const actions = panelJumpActions(stateRef.current, panelId)
    if (actions == null) return
    if (actions.length > 0) {
      persist(applyJumpActions(stateRef.current, actions))
    }
    setUnread((m) => notePanelViewed(m, panelId))
  }
  // Ref mirror for mount-time listeners (the Livebar menu-click path reads
  // through this, same discipline as stateRef).
  const jumpToPanelRef = useRef(jumpToPanel)
  jumpToPanelRef.current = jumpToPanel

  const dispatchShortcut = (cmd: ReturnType<typeof matchShortcut>) => {
    if (cmd == null) return
    const activeId = state.activeId
    switch (cmd) {
      case 'open-command-palette':
        // Ctrl+Shift+P (v2.2.0, #175): the palette overlays the shell; the
        // component itself is #175 — until it lands the state simply flips.
        setCommandPaletteOpen(true)
        break
      case 'open-settings':
        // Cmd+, (#39 follow-up): the macOS preferences convention.
        setSettingsOpen(true)
        break
      case 'new-workspace':
        persist(createWorkspace(state, defaultWorkspaceName(state)))
        break
      case 'new-tab':
        // Ctrl+Shift+T (#37 rework): a fresh terminal tab in the active
        // workspace — the browser instinct. Starts in the tab-I-was-on's
        // folder (quickupdate 2026-09-13), like the tab-bar "+".
        if (activeId != null)
          persist(
            addTab(stateRef.current, activeId, undefined, undefined, {
              inheritCwd: settingsRef.current.sessionRestoreEnabled,
            }),
          )
        break
      case 'next-workspace':
        setState(cycleWorkspace(1))
        break
      case 'prev-workspace':
        setState(cycleWorkspace(-1))
        break
      case 'split-horizontal':
        if (activeId != null) persist(splitPanel(state, activeId, 'horizontal'))
        break
      case 'split-vertical':
        if (activeId != null) persist(splitPanel(state, activeId, 'vertical'))
        break
      case 'close-panel': {
        if (activeId == null) break
        const panel = activePanelOf(state, activeId)
        // v0.2 Phase 4 / #28: the keyboard path asks the same live-process
        // question the X button does — one rule for every close path.
        if (panel != null) requestClosePanel(activeId, panel)
        break
      }
      case 'toggle-zoom':
        // #40 / story 48: zoom is pure runtime view state — setState, NOT
        // persist (no config write, nothing to save).
        if (activeId != null) setState(toggleZoom(stateRef.current, activeId))
        break
      case 'jump-to-unread': {
        // Ctrl+Shift+U (#57, v2.0.0): land on the MOST RECENTLY signaled
        // unread panel. No unread panels → a silent no-op (no error UI).
        // Landing clears that panel's marker, so the next press naturally
        // cycles to the next-most-recent unread — the documented cycling
        // falls straight out of the model, no extra state.
        const target = mostRecentUnread(unreadRef.current)
        if (target != null) jumpToPanel(target)
        break
      }
    }
  }

  // --- The menus' execution seam (v2.3.0, plan F2 / decision 3) --------------
  //
  // ONE execution path, two dispatchers: the 11 rebindable actions keep
  // dispatching through dispatchShortcut above (the menus pass their ids
  // straight through — the same cases the keyboard runs), and the MENU-ONLY
  // ids land here, on the seams that already exist. Nothing new is invented:
  //   - the settings toggles and the Agents View placement apply through
  //     applySettingByKey — the ONE mapping the CLI and the gateway share —
  //     so every surface stays in sync for free;
  //   - the shortcut editor opens the Settings dialog at its 'shortcuts'
  //     view (the initialView prop seam);
  //   - the view-label entry starts the SAME in-place rename the switcher
  //     tabs already offer (the labels' only control lives in the sidebar —
  //     placement 'off' renders no label control, so it falls back to the
  //     Settings dialog's main view);
  //   - a shell pick spawns through addTabInShell, the exact path the
  //     tab-bar arrow dropdown uses (same inheritCwd discipline);
  //   - the terminal clipboard entries ADDRESS the focused panel over a
  //     window CustomEvent — the panel's own surface runs its existing
  //     copy/paste paths (the listener is TerminalSurface's);
  //   - the Help links open through the opener plugin.
  const dispatchMenuAction = (id: MenuActionId, value?: string) => {
    switch (id) {
      case 'new-tab-in-shell': {
        const activeId = state.activeId
        if (activeId == null || value == null || value === '') break
        addTabInShell(activeId, value)
        break
      }
      case 'toggle-tab-branch':
      case 'toggle-tab-folders': {
        const key = id === 'toggle-tab-branch' ? 'show-tab-branch' : 'show-tab-folders'
        const current =
          id === 'toggle-tab-branch'
            ? settingsRef.current.showTabBranch
            : settingsRef.current.showTabFolders
        const outcome = applySettingByKey(key, current ? 'false' : 'true', settingsRef.current)
        if (outcome.ok) applySettings(outcome.patch)
        break
      }
      case 'agents-view-placement': {
        if (value !== 'off' && value !== 'docked' && value !== 'separate') break
        const outcome = applySettingByKey(
          'agents-view-placement',
          value,
          settingsRef.current,
        )
        if (outcome.ok) applySettings(outcome.patch)
        break
      }
      case 'open-shortcut-editor':
        openSettings('shortcuts')
        break
      case 'customize-view-labels': {
        // The rename control follows the placement (#152): separate renders
        // the switcher tabs (rename the one on screen), docked renders the
        // Local header, off renders neither.
        const placement = settingsRef.current.agentsViewPlacement
        if (placement === 'separate') startSwitcherRename(sidebarView === 'agents' ? 'agents' : 'local')
        else if (placement === 'docked') startSwitcherRename('local')
        else openSettings('main')
        break
      }
      case 'terminal-copy':
      case 'terminal-paste': {
        const activeId = stateRef.current.activeId
        const panelId = activeId != null ? activePanelOf(stateRef.current, activeId) : null
        if (panelId == null) break
        window.dispatchEvent(
          new CustomEvent('umux:menu-clipboard', {
            detail: { panelId, action: id === 'terminal-copy' ? 'copy' : 'paste' },
          }),
        )
        break
      }
      case 'open-website':
      case 'open-repo':
      case 'open-changelog': {
        const url =
          value ??
          (id === 'open-website'
            ? WHATS_NEW_LINKS.website
            : id === 'open-repo'
              ? WHATS_NEW_LINKS.github
              : WHATS_NEW_LINKS.changelog)
        if (url === '') break
        void openUrl(url).catch((err: unknown) =>
          console.error('open link failed:', err),
        )
        break
      }
    }
  }
  // Ref mirror for mount-time listeners (the native menu bar registers its
  // click handlers ONCE at startup — both dispatchers read through refs at
  // click time, the same discipline as jumpToPanelRef/stateRef above, so a
  // click never lands on a stale closure).
  const dispatchMenuActionRef = useRef(dispatchMenuAction)
  dispatchMenuActionRef.current = dispatchMenuAction
  const dispatchShortcutRef = useRef(dispatchShortcut)
  dispatchShortcutRef.current = dispatchShortcut

  // The platform gate (v2.3.0 plan F2/F3, decision 2): ONE UA read decides
  // which surface renders the menu map — macOS builds the native bar here
  // and renders no ☰ button; Windows/Linux get the ☰ dropdown (F4) and no
  // native bar. Runtime constant (the Livebar precedent on platform.ts).
  const menusPlatform: MenuPlatform = useMemo(
    () => (isMacOS(navigator.userAgent) ? 'mac' : 'other'),
    [],
  )

  // The menu map's dynamic sources, shared by BOTH surfaces (the native
  // bar's builder and the ☰ dropdown): the detected shells already through
  // the tabShellOptions shape (no Auto row) and the Help links.
  const appMenuSources: MenuDynamicSources = useMemo(
    () => ({
      shells: tabShellOptions(detectedShells, settings.defaultShell).filter(
        (o): o is { label: string; value: string } => o.value != null,
      ),
      links: {
        website: WHATS_NEW_LINKS.website,
        repo: WHATS_NEW_LINKS.github,
        changelog: WHATS_NEW_LINKS.changelog,
      },
    }),
    [detectedShells, settings.defaultShell],
  )

  // ONE routing for every menu surface: a menu-only id dispatches through
  // dispatchMenuAction (via the ref — the callers below register once),
  // a rebindable one through the keyboard's dispatchShortcut. One
  // execution story, no menu-local handlers.
  const dispatchAppAction = (id: ActionId | MenuActionId, value?: string) => {
    const menuOnly = (MENU_ACTIONS as ReadonlyArray<{ id: string }>).some(
      (def) => def.id === id,
    )
    if (menuOnly) dispatchMenuActionRef.current(id as MenuActionId, value)
    else dispatchShortcutRef.current(id as ActionId)
  }

  // The macOS native menu bar (plan F3, story #82): built from the SAME
  // map the ☰ renders, through the JS Menu API (no Rust surface; the
  // core:menu:default permission rides core:default — verified). REBUILT
  // when a shortcut rebind lands, the default shell changes, or the shell
  // detector resolves its list — every rebuild re-reads the live settings,
  // so the native labels follow Settings without a restart. Windows/Linux
  // never call the builder (the UA no-op inside initAppMenuBar is the
  // second gate).
  useEffect(() => {
    if (menusPlatform !== 'mac') return
    void initAppMenuBar({
      sources: appMenuSources,
      bindings: effectiveBindings(settings.shortcuts),
      onAction: dispatchAppAction,
    }).catch((e: unknown) => console.error('menu bar init failed:', e))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menusPlatform, appMenuSources, settings.shortcuts])

  // --- The ☰ menu (plan F4, story #83): Windows/Linux only -------------------
  //
  // The dropdown renders the same resolved sections menuSectionsFor builds
  // for the native bar, beside the sidebar header. The checkmarks read the
  // live settings at render time (undefined = not a checkable item); the
  // toggles and the placement map onto their settings values.
  const [appMenuOpen, setAppMenuOpen] = useState(false)
  const appMenuPop = usePopPresence(appMenuOpen)
  const appMenuAnchorRef = useRef<HTMLDivElement | null>(null)
  // The dropdown is position: FIXED (the sidebar clips its contents —
  // overflow: hidden for the collapse animation), so the coordinates are
  // measured off the button at open time (the tab-shell-dropdown
  // precedent).
  const [appMenuPos, setAppMenuPos] = useState<{ top: number; left: number } | null>(null)
  const appMenuSections = useMemo(
    () => menuSectionsFor(menusPlatform, appMenuSources, effectiveBindings(settings.shortcuts)),
    [menusPlatform, appMenuSources, settings.shortcuts],
  )
  const appMenuCheckedOf = (id: string, value?: string): boolean | undefined => {
    if (id === 'toggle-tab-branch') return settings.showTabBranch
    if (id === 'toggle-tab-folders') return settings.showTabFolders
    if (id === 'agents-view-placement') return settings.agentsViewPlacement === value
    return undefined
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const cmd = matchShortcut(
        {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          metaKey: e.metaKey,
          // activeTagOf: xterm's helper textarea IS the terminal — shortcuts
          // must keep working with focus inside a panel (#40 HITL).
          activeTag: activeTagOf(document.activeElement),
        },
        // The rebinding overrides (#174, v2.2.0): read through the ref at
        // EVENT time (the same discipline as every other dispatcher), so a
        // rebinding in Settings takes effect on the very next keypress —
        // the effect re-binds on state change and the ref always carries
        // the freshest settings.
        settingsRef.current.shortcuts,
      )
      if (cmd == null) return
      e.preventDefault()
      dispatchShortcut(cmd)
    }
    // Capture phase: intercept before xterm's textarea handles the key.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  // Tab fullscreen (2026-09-08): ESC is the way out. Capture phase on window,
  // BEFORE xterm's textarea — the keypress both exits the mode and is kept
  // from the shell (no stray ESC byte lands in the terminal as the chrome
  // comes back).
  useEffect(() => {
    if (fullscreenTab == null) return
    const onFullscreenKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      setFullscreenTab(null)
    }
    window.addEventListener('keydown', onFullscreenKey, true)
    return () => window.removeEventListener('keydown', onFullscreenKey, true)
  }, [fullscreenTab])

  // The fullscreen tab must keep existing AND stay open: its shell running
  // `exit` (tab closes) or a batch close that removes the workspace drops the
  // mode with it — otherwise the shell would sit chromeless over nothing.
  useEffect(() => {
    if (fullscreenTab == null) return
    const ws = state.workspaces.find((w) => w.id === fullscreenTab.workspaceId)
    const alive =
      state.openIds.includes(fullscreenTab.workspaceId) &&
      ws?.tabs?.some((t) => t.id === fullscreenTab.tabId)
    if (!alive) setFullscreenTab(null)
  }, [state, fullscreenTab])

  const startCreate = () => {
    // The create form lives in the LOCAL view (v2.0.0 switcher): a "New
    // workspace" fired from another view's context menu lands there first.
    setSidebarView('local')
    setCreatingKind('workspace')
    setEditingId(null)
    setEditingGroupId(null)
  }

  /// The "New group" action (#48): the same inline-field pattern, appending
  /// an empty group at the end of the top level.
  const startCreateGroup = () => {
    setSidebarView('local')
    setCreatingKind('group')
    setEditingId(null)
    setEditingGroupId(null)
  }

  const handleCreate = () => {
    const name = draftName.trim()
    if (name === '') return
    persist(
      creatingKind === 'group'
        ? createGroup(state, name)
        : createWorkspace(state, name),
    )
    setDraftName('')
    setCreatingKind(null)
  }

  /// Cancel creation (#37, generalized in #48): hide the name form and drop
  /// the draft. The visible × button and the Escape key share this one path.
  const cancelCreate = () => {
    setCreatingKind(null)
    setDraftName('')
  }

  const startRename = (ws: Workspace) => {
    setEditingId(ws.id)
    setEditName(ws.name)
  }

  const commitRename = (id: string) => {
    const name = editName.trim()
    setEditingId(null)
    if (name !== '') persist(renameWorkspace(state, id, name))
  }

  // --- Tab rename + pin (#37 follow-up) ------------------------------------
  // The tab-level twins of the workspace actions: one inline-edit path
  // (double-click or the tab menu), definitions persist on commit, and the
  // pin groups tabs at the top of their bar (setTabPinned keeps the
  // invariant).
  const startTabRename = (wsId: string, tabId: string, current?: string) => {
    // Belt and braces: when the caller does not pass the current name, look
    // it up — the input must always open showing the tab's existing name
    // (HITL: "when I click rename, the input should hold the current name").
    const fallback = stateRef.current.workspaces
      .find((w) => w.id === wsId)
      ?.tabs?.find((t) => t.id === tabId)?.name
    setEditingTab({ wsId, tabId })
    setEditTabName(current ?? fallback ?? '')
  }

  const cancelTabRename = () => {
    setEditingTab(null)
    setEditTabName('')
  }

  const commitTabRename = (wsId: string, tabId: string) => {
    const name = editTabName
    setEditingTab(null)
    setEditTabName('')
    // An empty commit is a CANCEL, not "unname": a nameless tab would fall
    // back to a POSITIONAL number, which reshuffles on pin/reorder (the
    // very bug class this UI just escaped).
    if (name.trim() === '') return
    persist(renameTab(stateRef.current, wsId, tabId, name))
  }

  const renameTabFromMenu = () => {
    const { workspaceId, tabId } = menu ?? {}
    setMenu(null)
    if (workspaceId == null || tabId == null) return
    const tab = stateRef.current.workspaces
      .find((w) => w.id === workspaceId)
      ?.tabs?.find((t) => t.id === tabId)
    if (tab != null) startTabRename(workspaceId, tabId, tab.name)
  }

  const togglePinTabFromMenu = () => {
    const { workspaceId, tabId } = menu ?? {}
    setMenu(null)
    if (workspaceId == null || tabId == null) return
    const tab = stateRef.current.workspaces
      .find((w) => w.id === workspaceId)
      ?.tabs?.find((t) => t.id === tabId)
    persist(setTabPinned(stateRef.current, workspaceId, tabId, tab?.pinned !== true))
  }

  const closeTabFromMenu = () => {
    const { workspaceId, tabId } = menu ?? {}
    setMenu(null)
    if (workspaceId == null || tabId == null) return
    const ws = stateRef.current.workspaces.find((w) => w.id === workspaceId)
    const index = ws?.tabs?.findIndex((t) => t.id === tabId) ?? -1
    const label = tabMenuLabel(ws, tabId, index)
    requestCloseTab(workspaceId, tabId, label)
  }

  // Restart terminal (#144): a fresh shell for EVERY pane of the tab. The
  // mechanism is a per-tab counter — bumping it re-keys the tab's surfaces,
  // and each surface answers by closing its PTY and booting a brand-new one
  // (the teardown/reboot contract is TerminalSurface's own). The tab's
  // structure is untouched; the workspace keeps at least one terminal anyway.
  const [restartTokens, setRestartTokens] = useState<Record<string, number>>({})
  const restartTabFromMenu = () => {
    const { workspaceId, tabId } = menu ?? {}
    setMenu(null)
    if (workspaceId == null || tabId == null) return
    setRestartTokens((prev) => ({ ...prev, [tabId]: (prev[tabId] ?? 0) + 1 }))
    // A restarted tab starts CLEAN: drop its panels' status machines and the
    // rendered statuses with them — fresh shells mean fresh agent state, and
    // a stale needs-input from the killed session must not survive the
    // restart. (The panel→pty map self-heals: each rebooted surface reports
    // its new handle through onOpened.)
    const tab = stateRef.current.workspaces
      .find((w) => w.id === workspaceId)
      ?.tabs?.find((t) => t.id === tabId)
    if (tab != null) {
      const ids = leafIds(tab.layout)
      for (const pid of ids) machinesRef.current.delete(pid)
      setStatuses((prev) => {
        const next = { ...prev }
        for (const pid of ids) delete next[pid]
        return next
      })
    }
  }

  /// Tab fullscreen (2026-09-08): activate the tab (its workspace's panel is
  /// the visible one — the chrome-hide CSS relies on that) and drop the whole
  /// chrome. ESC exits (the capture listener below).
  const enterTabFullscreen = () => {
    const { workspaceId, tabId } = menu ?? {}
    setMenu(null)
    if (workspaceId == null || tabId == null) return
    const s = stateRef.current
    if (!s.workspaces.some((w) => w.id === workspaceId)) return
    if (!s.workspaces.find((w) => w.id === workspaceId)?.tabs?.some((t) => t.id === tabId))
      return
    persist(switchTab(s, workspaceId, tabId))
    setFullscreenTab({ workspaceId, tabId })
  }

  const openMenu = (
    e: React.MouseEvent,
    header: boolean,
    workspaceId?: string,
    tabId?: string,
    groupId?: string,
  ) => {
    e.preventDefault()
    e.stopPropagation()
    // #43: the menu and the ports tooltip must never share pixels — the
    // tooltip painted OVER the menu's first items. Opening any context menu
    // dismisses a live tip (and any in-flight ports pull); it only comes
    // back on the next fresh hover of a row.
    holdPortsTip()
    portsSeq.current += 1
    setPortsTip(null)
    menuOpenedAtRef.current = Date.now()
    // The tab batch FREEZES at open time (#106): a real right-click opens
    // the menu TWICE (mousedown, then contextmenu) and the second open
    // replaces the whole menu state — the ids must ride ON the menu object,
    // or the second open would drop them and the batch items would vanish.
    let tabBatchIds: string[] | undefined
    if (tabId != null && workspaceId != null) {
      const sel = tabSelectionRef.current
      if (sel != null && sel.wsId === workspaceId && sel.ids.length > 0) {
        const live = (sel.ids.includes(tabId) ? sel.ids : [...sel.ids, tabId]).filter(
          (tid) =>
            stateRef.current.workspaces
              .find((w) => w.id === workspaceId)
              ?.tabs?.some((t) => t.id === tid),
        )
        if (live.length > 1) tabBatchIds = live
      }
    }
    setMenu({
      x: e.clientX,
      y: e.clientY,
      header,
      workspaceId,
      tabId,
      groupId,
      ...(tabBatchIds != null ? { tabBatchIds } : {}),
    })
  }

  const deleteFromMenu = () => {
    const id = menu?.workspaceId
    setMenu(null)
    if (id == null) return
    // Ask through the shared modal (window.confirm is a no-op returning
    // false inside WKWebView — see the pendingDelete block above).
    const ws = stateRef.current.workspaces.find((w) => w.id === id)
    setPendingDelete({ id, name: ws?.name ?? 'workspace' })
  }

  const splitFromMenu = (orientation: Orientation) => {
    const id = menu?.workspaceId
    setMenu(null)
    if (id == null) return
    splitWorkspace(id, orientation)
  }

  /// Separate (#121): the split terminals of the right-clicked tab become
  /// separate TABS — one per panel — so every terminal earns its own folder
  /// line and Status Agent chip in the sidebar. The pure op keeps the
  /// panels' live shells (PTYs) intact; only the tab structure moves.
  const separateFromMenu = () => {
    const id = menu?.workspaceId
    const tabId = menu?.tabId
    setMenu(null)
    if (id == null || tabId == null) return
    persist(separateTab(stateRef.current, id, tabId))
  }

  /// Pin/unpin from the context menu (#37): flips the workspace's pinned flag
  /// and moves it to the top group (setWorkspacePinned keeps the invariant).
  const togglePinFromMenu = () => {
    const id = menu?.workspaceId
    setMenu(null)
    if (id == null) return
    const ws = stateRef.current.workspaces.find((w) => w.id === id)
    persist(setWorkspacePinned(stateRef.current, id, ws?.pinned !== true))
  }

  /// Rename from the context menu (#37): opens the SAME inline edit the pencil
  /// icon uses — one rename path everywhere.
  const renameFromMenu = () => {
    const id = menu?.workspaceId
    setMenu(null)
    if (id == null) return
    const ws = stateRef.current.workspaces.find((w) => w.id === id)
    if (ws != null) startRename(ws)
  }

  /// Open the color swatch picker (#69): swaps the menu's contents IN PLACE
  /// for the eight palette swatches + clear (the "Move to group…" pattern —
  /// stopPropagation on the entry keeps the close-on-click from firing).
  /// The target is whichever node the menu was opened FROM (#70): a tab, a
  /// workspace, or a group.
  const openColorPicker = () => {
    const target = menu?.tabId ?? menu?.workspaceId ?? menu?.groupId
    if (target == null) return
    setMenu((m) => (m == null ? m : { ...m, colorPickerFor: target }))
  }

  /// The CURRENT color of the picker's target node, whichever kind it is —
  /// the "picked — again to clear" read for the swatch rows.
  const colorOfMenuTarget = (targetId: string): string | null => {
    if (menu?.tabId != null) {
      for (const w of stateRef.current.workspaces) {
        const tab = w.tabs?.find((t) => t.id === targetId)
        if (tab != null) return tab.color ?? null
      }
      return null
    }
    if (stateRef.current.groups.some((g) => g.id === targetId)) {
      return stateRef.current.groups.find((g) => g.id === targetId)?.color ?? null
    }
    return stateRef.current.workspaces.find((w) => w.id === targetId)?.color ?? null
  }

  /// Pick a swatch — or clear (#69, #70). Picking the ALREADY chosen swatch
  /// again unsets (toggle), as does "Clear color"; the setter drops the key
  /// on clear so the payload stays byte-identical to a never-colored node.
  /// The picker target decides the model path: tab, group, or workspace.
  const pickWorkspaceColor = (color: string | null) => {
    const targetId = menu?.colorPickerFor
    const tabId = menu?.tabId
    setMenu(null)
    if (targetId == null) return
    const toggle = (current: string | null) => (current === color ? null : color)
    if (tabId != null) {
      // Tab path (#70): the menu was opened from a TERMINAL TAB; its owning
      // workspace is the menu's workspaceId.
      const wsId = menu?.workspaceId
      if (wsId == null) return
      const current = colorOfMenuTarget(targetId)
      persist(setTabColor(stateRef.current, wsId, tabId, toggle(current)))
      return
    }
    if (stateRef.current.groups.some((g) => g.id === targetId)) {
      const current = colorOfMenuTarget(targetId)
      persist(setGroupColor(stateRef.current, targetId, toggle(current)))
      return
    }
    persist(setWorkspaceColor(stateRef.current, targetId, toggle(colorOfMenuTarget(targetId))))
  }

  // --- Group actions (#48; completed in #51/#52) ------------------------------
  // Inline rename (pencil icon or the group menu), Pin/Unpin (#52), Unpack
  // (#51: dissolve — the children return to top level), and the destructive
  // Delete: a BARE group deletes outright, anything else goes through the
  // SHARED confirmation dialog (#51) with the affected-workspace count and a
  // live-process warning.

  const startGroupRename = (g: Group) => {
    setEditingGroupId(g.id)
    setEditGroupName(g.name)
  }

  const commitGroupRename = (id: string) => {
    const name = editGroupName.trim()
    setEditingGroupId(null)
    if (name !== '') persist(renameGroup(stateRef.current, id, name))
  }

  const renameGroupFromMenu = () => {
    const gid = menu?.groupId
    setMenu(null)
    if (gid == null) return
    const g = stateRef.current.groups.find((x) => x.id === gid)
    if (g != null) startGroupRename(g)
  }

  const deleteGroupFromMenu = () => {
    const gid = menu?.groupId
    setMenu(null)
    if (gid == null) return
    requestDeleteGroup(gid)
  }

  /// Unpack from the group menu (#51): dissolve the group — every workspace
  /// and subgroup it holds returns to top level, nothing closes.
  const unpackGroupFromMenu = () => {
    const gid = menu?.groupId
    setMenu(null)
    if (gid == null) return
    persist(unpackGroup(stateRef.current, gid))
  }

  /// Pin/unpin a group from its context menu (#52): a pinned group leads at
  /// its own level (setGroupPinned keeps the ordering).
  const togglePinGroupFromMenu = () => {
    const gid = menu?.groupId
    setMenu(null)
    if (gid == null) return
    const g = stateRef.current.groups.find((x) => x.id === gid)
    persist(setGroupPinned(stateRef.current, gid, g?.pinned !== true))
  }

  // --- Batch selection actions (#53) -----------------------------------------
  // The selection menu applies each action to EVERY selected node through the
  // workspaces.ts batch ops. The destructive ones (Close all with live
  // processes, Delete all) resolve to ONE shared confirmation naming the
  // total affected workspaces and the live-process count — the same dialog
  // the single-node paths use.

  /// Pin all / Unpin all (#53): every selected node gets the same flag. The
  /// menu shows "Pin all" while ANY member is unpinned, else "Unpin all".
  const batchPinFromMenu = (pinned: boolean) => {
    const ids = menuBatchIds
    setMenu(null)
    if (ids == null) return
    persist(setNodesPinned(stateRef.current, ids, pinned))
    setSelectedIds([])
  }

  /// Delete all (#53): resolves the selection to the affected workspace set
  /// (selected groups contribute their whole subtrees) and opens ONE shared
  /// confirmation with the total count and the live-process warning. Confirm
  /// applies deleteNodes to the original selection — overlapping members (a
  /// group AND a workspace inside it) are deduped by the ops themselves.
  const batchDeleteFromMenu = () => {
    const ids = menuBatchIds
    setMenu(null)
    if (ids == null) return
    const affected = new Set<string>()
    for (const id of ids) {
      if (stateRef.current.groups.some((g) => g.id === id)) {
        for (const nodeId of groupSubtreeIds(stateRef.current, id)) {
          if (stateRef.current.workspaces.some((w) => w.id === nodeId)) {
            affected.add(nodeId)
          }
        }
      } else if (stateRef.current.workspaces.some((w) => w.id === id)) {
        affected.add(id)
      }
    }
    const workspaceCount = batchDeleteWorkspaceCount(stateRef.current, ids)
    if (workspaceCount === 0 && affected.size === 0) {
      setSelectedIds([])
      return
    }
    const locals = [...affected].flatMap((id) =>
      panelIdsOf(stateRef.current, id)
        .map((pid) => ptyIdsRef.current.get(pid))
        .filter((e): e is PtyEntry => e != null && e.kind === 'local'),
    )
    if (locals.length === 0) {
      setPendingBatchDelete({ ids, workspaceCount, busyCount: 0 })
      return
    }
    void Promise.all(
      locals.map((e) =>
        invoke<boolean>('pty_is_busy', { id: e.id }).catch(() => false),
      ),
    ).then((results) => {
      setPendingBatchDelete({
        ids,
        workspaceCount,
        busyCount: results.filter(Boolean).length,
      })
    })
  }

  const confirmBatchDelete = () => {
    const pending = pendingBatchDelete
    setPendingBatchDelete(null)
    if (pending == null) return
    persist(deleteNodes(stateRef.current, pending.ids))
    setSelectedIds([])
    void snapshotAndPersist()
  }

  /// Ask-or-delete for a group (#51): a BARE group (nothing inside at any
  /// depth) deletes outright — nothing can be lost. Anything else opens the
  /// shared confirmation, but only after counting how many of the affected
  /// workspaces' LOCAL panels have a running process (same pty_is_busy
  /// batch the workspace close uses) so the dialog can warn.
  const requestDeleteGroup = (gid: string) => {
    const group = stateRef.current.groups.find((g) => g.id === gid)
    if (group == null) return
    if (isGroupEmpty(stateRef.current, gid)) {
      persist(deleteGroup(stateRef.current, gid))
      return
    }
    const affected = stateRef.current.workspaces.filter(
      (w) => w.groupId != null && groupSubtreeIds(stateRef.current, gid).includes(w.groupId),
    )
    const locals = affected.flatMap((w) =>
      panelIdsOf(stateRef.current, w.id)
        .map((pid) => ptyIdsRef.current.get(pid))
        .filter((e): e is PtyEntry => e != null && e.kind === 'local'),
    )
    if (locals.length === 0) {
      setPendingDeleteGroup({
        groupId: gid,
        name: group.name,
        workspaceCount: affected.length,
        busyCount: 0,
      })
      return
    }
    void Promise.all(
      locals.map((e) =>
        invoke<boolean>('pty_is_busy', { id: e.id }).catch(() => false),
      ),
    ).then((results) => {
      setPendingDeleteGroup({
        groupId: gid,
        name: group.name,
        workspaceCount: affected.length,
        busyCount: results.filter(Boolean).length,
      })
    })
  }

  const confirmDeleteGroup = () => {
    const pending = pendingDeleteGroup
    setPendingDeleteGroup(null)
    if (pending == null) return
    persist(deleteGroupSubtree(stateRef.current, pending.groupId))
    void snapshotAndPersist()
  }

  // --- Move to group… (#49) ---------------------------------------------------
  // The workspace menu's "Move to group…" swaps the menu's contents for the
  // picker IN PLACE (same coordinates): one button per top-level group (the
  // current group is left out — moving there is a no-op), plus the inline
  // fresh-name field that creates a group and files the workspace into it.

  // Batch mode for the context menu (#53): opened from a row that is part of
  // a MULTI selection (and the selection still resolves to live nodes), the
  // menu shows the batch actions instead of the single-node ones. A
  // right-click on an unselected row stays a single-node menu.
  const menuBatchIds =
    menu != null &&
    menu.tabId == null &&
    menu.groupPickerFor == null &&
    ((menu.workspaceId != null && selectedIds.includes(menu.workspaceId)) ||
      (menu.groupId != null && selectedIds.includes(menu.groupId))) &&
    selectedIds.filter(
      (id) =>
        state.groups.some((g) => g.id === id) ||
        state.workspaces.some((w) => w.id === id),
    ).length > 1
      ? selectedIds.filter(
          (id) =>
            state.groups.some((g) => g.id === id) ||
            state.workspaces.some((w) => w.id === id),
        )
      : null
  // The TAB batch rides FROZEN on the menu itself (see MenuState) — decided
  // once at open time, immune to the double-open and to any selection
  // change between the press and the render.
  const menuTabBatchIds = menu?.tabBatchIds ?? null
  const showTabBatch = menuTabBatchIds != null && menuTabBatchIds.length > 1
  const openGroupPicker = () => {
    const wsId = menu?.workspaceId ?? menu?.groupId
    if (wsId == null) return
    // The batch selection menu's picker (#53) moves the whole selection.
    setMenu((m) =>
      m == null ? m : { ...m, groupPickerFor: wsId, batchMove: menuBatchIds != null },
    )
    setNewGroupName('')
  }

  const pickExistingGroup = (groupId: string) => {
    const wsId = menu?.groupPickerFor
    const batch = menu?.batchMove === true
    setMenu(null)
    if (wsId == null) return
    if (batch) {
      persist(moveNodes(stateRef.current, selectedIdsRef.current, { parentId: groupId }))
      setSelectedIds([])
      return
    }
    persist(moveNode(stateRef.current, wsId, { parentId: groupId }))
  }

  const pickNewGroup = () => {
    const wsId = menu?.groupPickerFor
    const batch = menu?.batchMove === true
    const name = newGroupName.trim()
    setMenu(null)
    setNewGroupName('')
    if (wsId == null || name === '') return
    if (batch) {
      // Create the group on the fly, then file the WHOLE selection into it
      // (#53) — the batch twin of moveToNewGroup.
      const created = createGroup(stateRef.current, name)
      const gid = created.groups[created.groups.length - 1].id
      persist(moveNodes(created, selectedIdsRef.current, { parentId: gid }))
      setSelectedIds([])
      return
    }
    persist(moveToNewGroup(stateRef.current, wsId, name))
  }

  // --- Tab batch actions (#106) -----------------------------------------------
  // The two entries the multi-selection menu offers, resolving through the
  // same pure ops a solo action uses (moveTabsToWorkspace / closeTabs).

  const openWorkspacePickerFromMenu = () => {
    const wsId = menu?.workspaceId
    if (wsId == null) return
    setMenu((m) => (m == null ? m : { ...m, wsPickerFor: wsId }))
  }

  const pickMoveTabsToWorkspace = (toId: string) => {
    const wsId = menu?.wsPickerFor
    const ids = menuTabBatchIds
    setMenu(null)
    if (wsId == null || ids == null || ids.length === 0) return
    persist(moveTabsToWorkspace(stateRef.current, wsId, ids, toId))
    setTabSelection(null)
  }

  const closeSelectedTabsFromMenu = () => {
    const wsId = menu?.workspaceId
    const ids = menuTabBatchIds
    setMenu(null)
    if (wsId == null || ids == null || ids.length === 0) return
    requestBatchCloseTabs(wsId, ids)
  }

  const minimize = () => { void getCurrentWindow().minimize() }
  const toggleMaximize = () => { void getCurrentWindow().toggleMaximize() }
  const close = () => { void getCurrentWindow().close() }

  // Split a workspace's ACTIVE panel (v0.2 / #25 — unlimited panels, no cap;
  // the split targets whichever panel is focused). The layout tree is
  // persisted with the workspace, so the split survives a restart; the new
  // leaf inherits the target's panel config (#29) and a freshness snapshot
  // rides the same save.
  const splitWorkspace = (id: string, orientation: Orientation) => {
    persist(splitPanel(state, id, orientation))
    void snapshotAndPersist()
  }

  // Focus a panel of a workspace — wired to BOTH pane clicks and keystrokes
  // (HITL round 6: typing in a panel makes it the active one). Only re-renders
  // when the active panel actually changes, so per-keystroke calls on an
  // already-active panel are free.
  //
  // MUST read stateRef.current, not the closure `state`: TerminalSurface
  // registers its onData handler once at mount, so every keystroke arrives
  // through a first-render closure. Reading the captured `state` here
  // replaced the WHOLE state with a stale snapshot on every keypress — the
  // app visibly jumped back to another workspace while typing (HITL: "press
  // d and it switches workspaces").
  const focusWorkspacePanel = (id: string, panelId: string) => {
    applySignal(panelId, 'focus')
    if (activePanelOf(stateRef.current, id) !== panelId) {
      setState(focusPanel(stateRef.current, id, panelId))
    }
  }

  // Zoom a panel from its own chrome button (#40): the button zooms the panel
  // it sits on, so focus lands there FIRST and the toggle names the panel
  // explicitly (the shortcut path targets the focused panel instead). One
  // composed update — focus then toggle — over the freshest state.
  const toggleWorkspaceZoom = (id: string, panelId: string) => {
    const focused = focusPanel(stateRef.current, id, panelId)
    setState(toggleZoom(focused, id, panelId))
  }

  // --- Safe panel closing (v0.2 Phase 4 / #28) -----------------------------
  //
  // ONE rule for every close path (X button, Ctrl+Shift+W, workspace close):
  // ask the backend whether a live process owns the panel's terminal; if yes,
  // confirm through the shared dialog naming the risk; if no (idle prompt or
  // an already-exited shell), close immediately and silently. The panelId →
  // backend-handle map is filled by each surface's onOpened report.
  type PtyEntry = { kind: 'local' | 'ssh'; id: number }
  const ptyIdsRef = useRef<Map<string, PtyEntry>>(new Map())
  // v2.1.0 PO round 6: bumped on every shell-open report so the viewed-set
  // publisher (below, beside viewedPanels) re-runs — a panel split into the
  // CURRENTLY viewed tab gains its backend handle AFTER the layout leaf
  // exists, and the published handle list must catch up or a completion
  // landing in the brand-new panel would still ping.
  const [viewedPubTick, setViewedPubTick] = useState(0)
  // Trailing debounce so a burst of openings (boot with several tabs, a split)
  // collapses into ONE snapshot — event-driven (fires on shells REPORTING
  // open), never a poll. This is also what makes branch labels (#41) appear
  // promptly: brand-new panels have no recorded workingDirectory until a
  // snapshot lands; without this they'd wait for the next 20 s periodic tick.
  const openSnapshotTimer = useRef<number | null>(null)
  const notePanelOpened = useCallback(
    (panelId: string, ptyId: number, remote: boolean) => {
      ptyIdsRef.current.set(panelId, { kind: remote ? 'ssh' : 'local', id: ptyId })
      // v2.1.0 PO round 6: the handle map just moved — republish the viewed
      // set so a panel opened into the viewed tab is covered from its first
      // byte (the publisher reads this map; the layout alone can't see it).
      setViewedPubTick((t) => t + 1)
      if (openSnapshotTimer.current != null) {
        window.clearTimeout(openSnapshotTimer.current)
      }
      openSnapshotTimer.current = window.setTimeout(() => {
        openSnapshotTimer.current = null
        void snapshotAndPersist()
      }, 150)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  // --- Sleep (v2.1.0 PO round 4, ref #162): Sleep IS Close --------------------
  //
  // Sleep runs the EXACT close path — closeTab / closeTabs / closeWorkspace —
  // so the element (tab / selection / workspace) vanishes from its bar, the
  // sidebar and the view precisely the way a Close leaves it: same removal,
  // same activation walk, same persistence, nothing left to click. The ONE
  // difference lives underneath: the panels' PTYs are SUSPENDED first
  // (pty_suspend — in-process sessions freeze at the OS level; backends that
  // cannot suspend answer false and simply keep running) and the surfaces'
  // teardown is told NOT to close them (suspendedPanelsRef below), so the
  // processes stay asleep in the background instead of dying. No marker, no
  // chip, no placeholder, no Wake entry anywhere — a slept element is
  // indistinguishable from a closed one. RUNTIME state: a relaunch starts
  // from the persisted (close-shaped) tree.
  const suspendedPanelsRef = useRef<Set<string>>(new Set())
  /// Suspend the panels' PTYs SYNCHRONOUSLY (the ref mark must land before
  /// the close op's re-render unmounts the surfaces) and fire the backend
  /// calls detached. A failed call changes nothing visible — the element is
  /// gone either way, exactly like a Close whose kill failed silently.
  const suspendPanels = useCallback((panelIds: string[]) => {
    for (const pid of panelIds) {
      const entry = ptyIdsRef.current.get(pid)
      if (entry == null) continue
      suspendedPanelsRef.current.add(pid)
      void invoke<boolean>('pty_suspend', { id: entry.id }).catch(() => {})
    }
  }, [])
  /// Sleep the selected TABS (the batch tab menu): suspend every selected
  /// tab's panels, then the SAME closeTabs the Close selected entry runs —
  /// per-tab guards intact ("a workspace keeps at least one tab"), selection
  /// cleared like the batch close clears it. Pinned tabs are SKIPPED
  /// (#103, v2.3.0): Sleep IS Close (v2.1.0), so a batch that may not close
  /// a pinned tab may not sleep it either.
  const sleepTabsFromMenu = (workspaceId: string, tabIds: string[]) => {
    setMenu(null)
    const ws = stateRef.current.workspaces.find((w) => w.id === workspaceId)
    if (ws == null) return
    const live = tabIds.filter((tid) => ws.tabs?.some((t) => t.id === tid))
    const closable = live.filter(
      (tid) => ws.tabs?.find((t) => t.id === tid)?.pinned !== true,
    )
    if (closable.length === 0) return
    suspendPanels(
      closable.flatMap((tid) => {
        const tab = ws.tabs?.find((t) => t.id === tid)
        return tab == null ? [] : leafIds(tab.layout)
      }),
    )
    persist(closeTabs(stateRef.current, workspaceId, closable))
    setTabSelection(null)
    void snapshotAndPersist()
  }
  /// Sleep ONE workspace (the single workspace menu): suspend its panels,
  /// then the SAME closeWorkspace the batch close runs per member — the
  /// panels leave the view, activation hands to a sibling, the row closes
  /// exactly like a closed workspace's row.
  const sleepWorkspaceFromMenu = (workspaceId: string) => {
    setMenu(null)
    suspendPanels(panelIdsOf(stateRef.current, workspaceId))
    setState(closeWorkspaces(stateRef.current, [workspaceId]))
    void snapshotAndPersist()
  }
  /// Sleep the multi-selection (the batch menu): the selected WORKSPACES —
  /// groups contribute nothing (sleeping is a workspace concept, the batch
  /// close's own rule). Suspend, then the SAME closeWorkspaces the old Close
  /// all ran, selection cleared like it cleared.
  const sleepBatchFromMenu = (ids: string[]) => {
    setMenu(null)
    const sleepingIds = ids.filter((id) =>
      stateRef.current.workspaces.some((w) => w.id === id),
    )
    if (sleepingIds.length === 0) return
    suspendPanels(
      sleepingIds.flatMap((id) => panelIdsOf(stateRef.current, id)),
    )
    setState(closeWorkspaces(stateRef.current, sleepingIds))
    setSelectedIds([])
    void snapshotAndPersist()
  }

  // A close waiting on the user's confirmation (null = none pending).
  // Rendered by CloseConfirmDialog.
  type PendingClose =
    | { kind: 'panel'; workspaceId: string; panelId: string; label: string }
    | { kind: 'tab'; workspaceId: string; tabId: string; label: string; busyCount: number }
    // Batch close of a multi-selection (#53): one confirmation for every
    // selected workspace's live processes.
    | { kind: 'batch-close'; workspaceIds: string[]; busyCount: number }
    // Batch close of the selected TABS (#106): one confirmation across
    // every selected tab's live processes. `skippedPinned` (#103, v2.3.0):
    // how many pinned tabs the batch spared, named in the dialog when > 0.
    | {
        kind: 'batch-tab-close'
        workspaceId: string
        tabIds: string[]
        busyCount: number
        skippedPinned?: number
      }
    | null
  const [pendingClose, setPendingClose] = useState<PendingClose>(null)
  // The shared confirm dialogs play their exit animations through the
  // popPresence holds (v2.1.0 UX polish); the frozen values keep the titles
  // and messages stable through the fade.
  const pendingClosePop = usePopShown<PendingClose>(pendingClose, (p) => p == null)
  const pendingCloseShown = pendingClosePop.shown

  /// Perform the actual per-panel close (post-confirmation or idle shortcut).
  const doClosePanel = (id: string, panelId: string) => {
    persist(closePanel(stateRef.current, id, panelId))
    // Freshness snapshot (#29): survivors' cwds land in the same save the
    // layout change writes; the closed leaf's entry was dropped above.
    void snapshotAndPersist()
  }

  /// Ask-or-close for one panel. Remote panels skip the check: the remote
  /// side is opaque by policy (OSC-only, no polling), and AC2 demands idle
  /// panels never ask.
  const requestClosePanel = (id: string, panelId: string) => {
    const entry = ptyIdsRef.current.get(panelId)
    if (entry == null || entry.kind !== 'local') {
      doClosePanel(id, panelId)
      return
    }
    void invoke<boolean>('pty_is_busy', { id: entry.id })
      .then((busy) => {
        if (!busy) {
          doClosePanel(id, panelId)
          return
        }
        const ws = stateRef.current.workspaces.find((w) => w.id === id)
        const short = panelId.slice(0, 4)
        setPendingClose({
          kind: 'panel',
          workspaceId: id,
          panelId,
          label: `${ws?.name ?? 'workspace'} · ${short}`,
        })
      })
      .catch((e) => {
        // Unknown handle (shell already gone) or a failed check: fall back to
        // v0.1's silent close rather than trapping the panel in the UI.
        console.error('pty_is_busy failed:', e)
        doClosePanel(id, panelId)
      })
  }

  /// Ask-or-close for a whole workspace: one confirmation naming HOW MANY
  /// panels have live processes, when any of them does. With no local panels
  /// to check (e.g. all remote, or none mounted yet) nothing can be busy, so
  /// the close happens synchronously like v0.1.
  const confirmPendingClose = () => {
    const pc = pendingClose
    setPendingClose(null)
    if (pc == null) return
    if (pc.kind === 'panel') doClosePanel(pc.workspaceId, pc.panelId)
    else if (pc.kind === 'tab') {
      persist(closeTab(stateRef.current, pc.workspaceId, pc.tabId))
      void snapshotAndPersist()
    } else if (pc.kind === 'batch-close') {
      setState(closeWorkspaces(stateRef.current, pc.workspaceIds))
      setSelectedIds([])
      void snapshotAndPersist()
    } else if (pc.kind === 'batch-tab-close') {
      persist(closeTabs(stateRef.current, pc.workspaceId, pc.tabIds))
      setTabSelection(null)
      void snapshotAndPersist()
    }
  }

  /// Ask-or-close for a TAB (#37 rework): one confirmation naming HOW MANY of
  /// the tab's panels have live processes, when any of them does — the same
  /// rule the workspace close uses (#28), one level down. With no local
  /// panels to check nothing can be busy, so the close is synchronous.
  /// The pinned guard (#103, v2.3.0): a pinned tab is UNCLOSABLE from every
  /// UI path — the invariant holds here even if a future caller forgets to
  /// disable its entry. Deliberately NOT in the pure closeTab: the ops are
  /// shared with the live CLI/socket (gatewayOps), and the PRD's rule is an
  /// against-accident UI rule — the CLI may still script a deliberate close.
  const requestCloseTab = (workspaceId: string, tabId: string, label: string) => {
    const ws = stateRef.current.workspaces.find((w) => w.id === workspaceId)
    const tab = ws?.tabs?.find((t) => t.id === tabId)
    if (ws == null || tab == null) return
    if (tab.pinned === true) return
    const locals = leafIds(tab.layout)
      .map((pid) => ptyIdsRef.current.get(pid))
      .filter((e): e is PtyEntry => e != null && e.kind === 'local')
    if (locals.length === 0) {
      persist(closeTab(stateRef.current, workspaceId, tabId))
      void snapshotAndPersist()
      return
    }
    void Promise.all(
      locals.map((e) =>
        invoke<boolean>('pty_is_busy', { id: e.id }).catch(() => false),
      ),
    ).then((results) => {
      const busyCount = results.filter(Boolean).length
      if (busyCount === 0) {
        persist(closeTab(stateRef.current, workspaceId, tabId))
        void snapshotAndPersist()
        return
      }
      setPendingClose({ kind: 'tab', workspaceId, tabId, label, busyCount })
    })
  }

  /// Ask-or-close for a batch of selected TABS (#106): ONE busy check across
  /// every local panel of every selected tab, then either a silent close or
  /// one confirmation naming the total — the same rule the single-tab close
  /// uses, scaled to the selection. The close applies through closeTabs, so
  /// every member keeps the single-tab guards (a workspace keeps at least
  /// one terminal). Pinned tabs are SKIPPED (#103, v2.3.0 — the batch must
  /// not close what a solo close cannot): the skipped count rides the
  /// confirmation so the dialog can name them.
  const requestBatchCloseTabs = (workspaceId: string, tabIds: string[]) => {
    const ws = stateRef.current.workspaces.find((w) => w.id === workspaceId)
    if (ws?.tabs == null) return
    const live = tabIds.filter((tid) => ws.tabs?.some((t) => t.id === tid))
    const closable = live.filter(
      (tid) => ws.tabs?.find((t) => t.id === tid)?.pinned !== true,
    )
    const skippedPinned = live.length - closable.length
    if (closable.length === 0) return
    const locals = ws.tabs
      .filter((t) => closable.includes(t.id))
      .flatMap((t) => leafIds(t.layout))
      .map((pid) => ptyIdsRef.current.get(pid))
      .filter((e): e is PtyEntry => e != null && e.kind === 'local')
    if (locals.length === 0) {
      persist(closeTabs(stateRef.current, workspaceId, closable))
      setTabSelection(null)
      void snapshotAndPersist()
      return
    }
    void Promise.all(
      locals.map((e) =>
        invoke<boolean>('pty_is_busy', { id: e.id }).catch(() => false),
      ),
    ).then((results) => {
      const busyCount = results.filter(Boolean).length
      if (busyCount === 0) {
        persist(closeTabs(stateRef.current, workspaceId, closable))
        setTabSelection(null)
        void snapshotAndPersist()
        return
      }
      setPendingClose({
        kind: 'batch-tab-close',
        workspaceId,
        tabIds: closable,
        busyCount,
        ...(skippedPinned > 0 ? { skippedPinned } : {}),
      })
    })
  }

  // --- Delete-workspace confirmation ----------------------------------------
  //
  // window.confirm is a dead end in the macOS WebView (WKWebView): it never
  // shows a dialog and synchronously returns false, so the delete silently
  // did nothing (HITL: "the Delete Workspace button doesn't work"). We render
  // the SAME shared modal the close paths use instead — one confirmation
  // language everywhere.
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(
    null,
  )
  const pendingDeletePop = usePopShown(pendingDelete, (p) => p == null)
  const pendingDeleteShown = pendingDeletePop.shown
  const confirmPendingDelete = () => {
    const pd = pendingDelete
    setPendingDelete(null)
    if (pd == null) return
    persist(deleteWorkspace(stateRef.current, pd.id))
  }

  // A GROUP delete waiting on the shared confirmation (#51): how many
  // workspaces the subtree holds and how many of their panels have live
  // processes — the same dialog the workspace close/delete renders.
  const [pendingDeleteGroup, setPendingDeleteGroup] = useState<{
    groupId: string
    name: string
    workspaceCount: number
    busyCount: number
  } | null>(null)
  const pendingDeleteGroupPop = usePopShown(pendingDeleteGroup, (p) => p == null)
  const pendingDeleteGroupShown = pendingDeleteGroupPop.shown

  // A BATCH delete waiting on the same shared confirmation (#53): the whole
  // selection's ids, the total affected workspace count (subtrees deduped)
  // and the live-process count.
  const [pendingBatchDelete, setPendingBatchDelete] = useState<{
    ids: string[]
    workspaceCount: number
    busyCount: number
  } | null>(null)
  const pendingBatchDeletePop = usePopShown(pendingBatchDelete, (p) => p == null)
  const pendingBatchDeleteShown = pendingBatchDeletePop.shown

  // Dragging a divider (story 18) updates state live (cheap, in-memory) while
  // the final ratio is persisted once, on pointer-up — one config write per
  // drag, not one per pointer-move. stateRef always holds the latest state.
  const stateRef = useRef(state)
  stateRef.current = state

  // Which directory each tab's branch label comes from (focused panel of the
  // active tab, first panel otherwise; null entries yield no label). Same
  // session-restore rule PanelSurfaces applies to the cwd prop.
  const tabBranchDirs = branchDirsByTab(state, settings.sessionRestoreEnabled)

  // --- Per-panel agent status (v0.2 Phase 2 / #26) -------------------------
  //
  // One pure AgentStatusMachine per panel leaf, held OUTSIDE React state:
  // output chunks fire onActivity many times per second and must not re-render
  // per chunk — only actual status TRANSITIONS update `statuses`. The clock is
  // injected (performance.now); the machine itself is unit-tested in
  // agentStatus.test.ts. This block is glue, verified in the HITL pass.
  const machinesRef = useRef<Map<string, AgentStatusMachine>>(new Map())
  // Waiting-ping gate (#76): one desktop ping per waiting session — a quietly
  // idle CLI's TUI repaints flip working↔needs-attention every few seconds,
  // and firing on transitions alone would ping on every cycle. Re-armed by
  // prompt submits and presence flips only; pure logic lives (and is tested)
  // in agentStatus.ts.
  const waitingPingGate = useRef(new WaitingPingGate())
  // Counts 500ms ticks so the presence poll fires every 4th one (~2s).
  const presenceTickCount = useRef(0)
  const [statuses, setStatuses] = useState<Record<string, AgentStatus>>({})
  // --- Unread markers (v2.0.0 / #56, plan F1) --------------------------------
  //
  // The pure model in unreadMarkers.ts, fed by the SAME signals the machines
  // consume: status transitions (already diffed — per-chunk calls never
  // reach the state update), real presence flips, and the "viewed" inputs
  // (focus / typing / activation / the viewed tab).
  // v2.1.0 PO round 5: the OS window focus IS a viewed input now — a glow may
  // only light on panels the user is NOT looking at, and looking at a tab
  // requires the window to be on top. An alt-tab away marks everything
  // (exactly the pre-round behavior); coming back re-enters "viewed".
  const [unread, setUnread] = useState<UnreadMarkers>(initialUnreadMarkers)
  const unreadRef = useRef(unread)
  unreadRef.current = unread
  // Whether the umux window holds the OS focus (tauri://focus, tauri://blur).
  // True at boot — the window that just launched is on top; a first event
  // corrects us if it was not. The ref mirrors the state for the mark-time
  // read inside applySignal (which must not re-subscribe per render).
  const [windowFocused, setWindowFocused] = useState(true)
  const windowFocusedRef = useRef(windowFocused)
  windowFocusedRef.current = windowFocused
  useEffect(() => {
    let disposed = false
    const unlistenP = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (!disposed) setWindowFocused(payload)
    })
    return () => {
      disposed = true
      void unlistenP.then((fn) => fn())
    }
  }, [])
  // Presence (model v2), kept as a NAME map for the Agents View (#128,
  // v2.0.0): panelId -> the known AI CLI's canonical name. The machines only
  // ever see the boolean (applySignal 'presence'); the NAME lands here from
  // the same poll answers, so the view can say "claude" instead of a bare
  // dot. Entries live exactly as long as the panel's pty entry.
  const [presence, setPresence] = useState<Record<string, string>>({})
  const presenceRef = useRef(presence)
  presenceRef.current = presence
  // "Currently viewed" (v2.1.0 PO round 5) = the OS window is focused AND the
  // panel belongs to the ACTIVE tab of the ACTIVE workspace — the whole
  // on-screen split counts (which pane owns the keyboard is irrelevant: a
  // completion landing in a side-by-side pane is as seen as one landing in
  // the focused pane). Background tabs / other workspaces stay unviewed, and
  // an UNFOCUSED window means nothing is viewed — marks accrue exactly as
  // they did whenever the user was not looking.
  const isViewedPanel = useCallback((panelId: string): boolean => {
    if (!windowFocusedRef.current) return false
    const s = stateRef.current
    if (s.activeId == null) return false
    const tab = activeTabOf(s, s.activeId)
    if (tab == null) return false
    return leafIds(tab.layout).includes(panelId)
  }, [])
  const applySignal = useCallback(
    (
      panelId: string,
      signal: 'activity' | 'completion' | 'focus' | 'resize' | 'input' | 'presence',
      value?: number | boolean,
    ) => {
      const machines = machinesRef.current
      let machine = machines.get(panelId)
      if (machine == null) {
        machine = new AgentStatusMachine()
        machines.set(panelId, machine)
      }
      const before = machine.status
      const now = performance.now()
      let presenceFlipped = false
      if (signal === 'activity') machine.onActivity(now, value as number)
      else if (signal === 'completion') machine.onCompletion(now)
      else if (signal === 'resize') machine.onRedraw(now)
      else if (signal === 'input') machine.onUserInput(now, value === true)
      else if (signal === 'presence') {
        // Re-arm the waiting-ping gate only on a REAL presence flip (a CLI
        // exited or a fresh one appeared): the poll repeats "still present"
        // every ~2s and those answers must not re-arm (the ~10s ping spam).
        if (machine.onPresence(now, value === true)) {
          presenceFlipped = true
          waitingPingGate.current.onPresenceChanged(panelId)
        }
      }
      else machine.onFocus(now)
      const after = machine.status
      if (after !== before) {
        setStatuses((prev) => ({ ...prev, [panelId]: after }))
        // The unread layer sees the SAME transition, with the viewed answer
        // computed NOW (a completion landing on the panel the user is
        // looking at never marks — F1's transition table).
        setUnread((m) =>
          noteStatusTransition(m, panelId, after, isViewedPanel(panelId), now),
        )
      }
      if (presenceFlipped) {
        setUnread((m) => notePresenceFlip(m, panelId, now))
      }
      // Focus and typing are the USER's "I am looking at this" gestures —
      // both clear the panel's marker outright (the machine's own NA-clearing
      // stays the sole clearer of chips; markers layer above it).
      if (signal === 'focus' || signal === 'input') {
        setUnread((m) => notePanelViewed(m, panelId))
      }
    },
    [isViewedPanel],
  )
  const notePanelActivity = useCallback(
    (panelId: string, bytes: number) => applySignal(panelId, 'activity', bytes),
    [applySignal],
  )
  const notePanelCompletion = useCallback(
    (panelId: string) => applySignal(panelId, 'completion'),
    [applySignal],
  )
  const notePanelViewportResize = useCallback(
    (panelId: string) => applySignal(panelId, 'resize'),
    [applySignal],
  )

  // --- Socket gateway bridge (#124, v1.8.0) ---------------------------------
  //
  // While the daemon is absent, the Rust gateway serves `workspaces.list`
  // to the CLI — and THIS component is the single owner of live state. The
  // `gateway_live_state_request` event carries a request id; the answer
  // invoke hands the CURRENT state back through refs (never a stale render
  // closure). A missing answer times out Rust-side; nothing to retry here.
  const statusesRef = useRef(statuses)
  statusesRef.current = statuses
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<{ id: number }>('gateway_live_state_request', (event) => {
      const s = stateRef.current
      invoke('gateway_live_state_respond', {
        id: event.payload.id,
        state: { workspaces: s.workspaces, groups: s.groups, order: s.order },
        agentStates: statusesRef.current,
      }).catch((e) => console.error('gateway_live_state_respond failed:', e))
    })
      .then((un) => {
        if (cancelled) un()
        else unlisten = un
      })
      .catch((e) => console.error('gateway_live_state_request listener failed:', e))
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])
  // Live MUTATIONS (#125) + the live I/O surface (#127/#128): the gateway
  // forwards every op that is not its own health or the composed list.
  // The layout ops run the SAME pure ops the UI uses (through gatewayOps),
  // so a CLI command cannot land anywhere a click could not; every
  // inherently-live op — terminal I/O, the session mapping, the #128
  // system actions — is answered by src/liveOps.ts through these injected
  // deps (the real Tauri adapters), so the whole catalog stays drivable by
  // the parity suite without a running app. ok answers persist (the
  // existing save path); errors answer the enumerated object verbatim.
  const liveDeps: LiveOpDeps = {
    invoke: <T,>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args),
    state: () => stateRef.current,
    settings: () => settingsRef.current,
    liveShell: (panelId) => (panelId == null ? null : ptyIdsRef.current.get(panelId) ?? null),
    applySettingPatch: (patch) => applySettingsRef.current(patch),
    relaunch: () => void relaunch(),
    window: () => getCurrentWindow(),
    openPath: (path) => openPath(path),
    revealItemInDir: (path) => revealItemInDir(path),
    openUrl: (url) => openUrl(url),
    updaterApi: defaultUpdaterApi,
    setFullscreen: (tabId) => {
      // The tab menu's own toggle, reachable from the gateway: the SAME
      // transient state the menu sets (ESC and the guard effects keep
      // working — the CLI cannot wedge the mode into an invalid state).
      if (tabId == null) {
        setFullscreenTab(null)
        return
      }
      for (const ws of stateRef.current.workspaces) {
        if (ws.tabs?.some((t) => t.id === tabId)) {
          setFullscreenTab({ workspaceId: ws.id, tabId })
          return
        }
      }
    },
  }
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    const answer = (id: number, payload: Record<string, unknown>) => {
      invoke('gateway_op_respond', { id, payload }).catch((e) =>
        console.error('gateway_op_respond failed:', e),
      )
    }
    listen<{ id: number; op: string; params?: unknown }>('gateway_op_request', (event) => {
      const { id, op, params } = event.payload
      const p = (params ?? {}) as Record<string, unknown>
      if (handleLiveOp(liveDeps, id, op, p)) return
      const outcome = applyGatewayOp(stateRef.current, op, p, () => crypto.randomUUID())
      if (outcome.ok) {
        persist(outcome.state)
        answer(id, { ok: true, result: outcome.result })
      } else {
        answer(id, { ok: false, error: outcome.error })
      }
    })
      .then((un) => {
        if (cancelled) un()
        else unlisten = un
      })
      .catch((e) => console.error('gateway_op_request listener failed:', e))
    return () => {
      cancelled = true
      unlisten?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Command-submitted cwd refresh (#44): the branch label must follow the
  // shell's LIVE directory — after `cd ..` out of a repository, waiting for
  // the 20s periodic tick left the old branch hanging on the row. Enter is
  // the one signal the frontend gets that a command just ran; a short
  // trailing debounce (one timer app-wide, last Enter wins) lets the shell
  // apply the command, then ONE snapshot reads every panel's cwd. Plain
  // keystrokes (submitted=false) arm nothing.
  const commandSnapshotTimer = useRef<number | null>(null)
  const notePanelUserInput = useCallback(
    (panelId: string, submitted: boolean) => {
      applySignal(panelId, 'input', submitted)
      if (!submitted) return
      // A SUBMITTED prompt is real engagement (#76): the wait that follows
      // the agent's work is a new event and may ping again.
      waitingPingGate.current.onPromptSubmitted(panelId)
      if (commandSnapshotTimer.current != null) {
        window.clearTimeout(commandSnapshotTimer.current)
      }
      commandSnapshotTimer.current = window.setTimeout(() => {
        commandSnapshotTimer.current = null
        void snapshotAndPersist()
      }, 400)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applySignal],
  )

  // Revealing a workspace makes its terminals repaint (geometry + focus
  // reporting), and hiding one can too — neither is agent work. On every
  // active-workspace switch, arm the machines' redraw-suppression window for
  // every open workspace's panels so the switch never flickers a Running
  // flash (HITL #1). Real streaming outlasts the 1s window and still shows.
  useEffect(() => {
    if (state.activeId == null) return
    for (const ws of stateRef.current.workspaces) {
      if (!stateRef.current.openIds.includes(ws.id)) continue
      for (const pid of panelIdsOf(stateRef.current, ws.id)) {
        applySignal(pid, 'resize')
      }
    }
  }, [state.activeId, applySignal])

  // Viewing clears markers (#56; v2.1.0 PO round 5): whenever the viewed tab
  // changes — workspace switch, tab switch, panel focus — or the window
  // REGAINS focus, EVERY panel of the tab that became the viewed one drops
  // its marker: the whole on-screen split is seen at once, not just the
  // keyboard owner. This is the structural twin of the explicit focus/input
  // clears in applySignal: it also covers activations that fire no per-panel
  // signal, and is idempotent for the unchanged case (notePanelViewed returns
  // the same record when nothing is marked).
  const viewedPanelId =
    state.activeId != null ? activePanelOf(state, state.activeId) : null
  // The set behind every RENDERED unread answer (v2.1.0 PO round 5): the
  // leaves of the active tab of the active workspace while the window is
  // focused, empty otherwise. Single source for the pane ring, tab badge,
  // sidebar badge, Agents View rows and the Livebar.
  const viewedPanels = useMemo<ReadonlySet<string>>(() => {
    if (!windowFocused || state.activeId == null) return EMPTY_VIEWED
    const tab = activeTabOf(state, state.activeId)
    if (tab == null) return EMPTY_VIEWED
    return new Set(leafIds(tab.layout))
  }, [windowFocused, state])
  // The ref mirror for read-at-event-time consumers (the waiting-ping gate in
  // the tick loop — same pattern as unreadRef/windowFocusedRef).
  const viewedPanelsRef = useRef(viewedPanels)
  viewedPanelsRef.current = viewedPanels
  // v2.1.0 PO round 6 — "Wycisz tylko oglądany panel": the desktop-notification
  // send decision lives in the backend's poster threads, which know only
  // backend handle ids — never which tab is on screen. This publishes the
  // viewed set (the SAME viewedPanels every unread badge reads — 377e9d0's
  // rule, not a second definition) as handle ids. Empty lists — an
  // unfocused/minimized window, nothing open — suppress nothing, so
  // background completions always fire. Local and SSH ids are disjoint id
  // spaces (SshManager mints its own), so they travel as two lists.
  // `viewedPubTick` covers the split-into-the-viewed-tab race: the handle
  // lands after the layout leaf, and notePanelOpened bumps it.
  useEffect(() => {
    const local: number[] = []
    const remote: number[] = []
    for (const pid of viewedPanels) {
      const entry = ptyIdsRef.current.get(pid)
      if (entry != null) (entry.kind === 'ssh' ? remote : local).push(entry.id)
    }
    void invoke('set_viewed_panels', { localIds: local, remoteIds: remote }).catch(() => {})
  }, [viewedPanels, viewedPubTick])
  useEffect(() => {
    if (!windowFocused || viewedPanelId == null) return
    const s = stateRef.current
    const tab = s.activeId != null ? activeTabOf(s, s.activeId) : null
    if (tab == null) return
    setUnread((m) => {
      let next = m
      for (const pid of leafIds(tab.layout)) next = notePanelViewed(next, pid)
      return next
    })
  }, [windowFocused, viewedPanelId])

  // --- Agents View data model (#128, v2.0.0 / plan F3) -----------------------
  //
  // The pure reconcile (agentsView.ts) runs whenever ANY row input moves —
  // the workspace tree, the live statuses, the presence names, the unread
  // markers, the viewed panel — and holds the ordered rows both sidebar
  // renderings (F5) and the Livebar (F6) render from. Membership/ordering
  // decisions live in the pure module; this is only the host glue.
  const [agentsView, setAgentsView] = useState<AgentsViewRuntime>(emptyAgentsView)
  const agentsViewRef = useRef(agentsView)
  agentsViewRef.current = agentsView
  useEffect(() => {
    setAgentsView(
      reconcileAgentsView(
        agentsViewRef.current,
        {
          state: stateRef.current,
          statuses,
          presence,
          lastSignalAt: unreadRef.current.lastSignalAt,
          unread: unreadRef.current,
          viewedPanelId,
          viewedPanels,
          sessionRestoreEnabled: settingsRef.current.sessionRestoreEnabled,
        },
        performance.now(),
      ),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, statuses, presence, unread, viewedPanelId, viewedPanels, settings.sessionRestoreEnabled])
  // Rows spanning more than one workspace show WHICH workspace each row
  // sits in (F5's rendering rule); a single-workspace set drops the column.
  const agentsSpanWorkspaces =
    new Set(agentsView.rows.map((r) => r.workspaceId)).size > 1

  // --- Livebar feeds (v2.0.0 / #181–#183, plan F6) ---------------------------
  //
  // The livebar is a SEPARATE WINDOW — it cannot read this component's
  // state, so the shell pushes the RAW row data (the F3 model + the git
  // branch cache resolved per panel) and the ONE segment config; the page
  // renders through the shared pure renderer and mirrors the cells into the
  // tray menu (decision 8: one config drives panel + menu + preview). A 2s
  // heartbeat keeps a freshly-opened panel fed even when nothing changes.
  //
  // macOS (PO 2026-12-19): the native popover has NO panel window — the page
  // that used to mirror the menu never loads there. The main window is the
  // mirror's source on that platform: the SAME heartbeat pushes
  // `livebar_update` through the SAME controller brain (dedupe + the frozen
  // menuNow) with a no-op render — nothing to draw in this window. Off-mac
  // the panel page mirrors; a second source here would churn the tray menu.
  const livebarMirrorRef = useRef<LivebarPanel | null>(null)
  const livebarOnMac = isMacOS(navigator.userAgent)
  const pushLivebarRows = useCallback(() => {
    if (!settingsRef.current.livebar.enabled) return
    const dirs = branchDirsByTab(stateRef.current, settingsRef.current.sessionRestoreEnabled)
    // The livebar is a SEPARATE webview with its own performance clock, so
    // detection times cross the bridge as EPOCH ms (Date.now — the only
    // clock both windows share): detectedAt(perf) → epoch.
    const perfNow = performance.now()
    const epochNow = Date.now()
    const rows: LivebarRowData[] = agentsViewRef.current.rows.map((r) => {
      const dir = (dirs[r.tabId] ?? []).find((e) => e.panelId === r.panelId)?.dir ?? null
      return {
        panelId: r.panelId,
        status: r.status,
        agentType: r.agentType,
        workspace: r.workspace,
        tab: r.tab,
        folder: r.folder,
        // The cached branch label (the tabBranch seam — async, cached, never
        // under the PTY lock); null = no repository, the segment hides.
        branch: dir != null ? (branchLabelsRef.current[dir] ?? null) : null,
        worktree: null,
        unread: r.unread,
        detectedAt: epochNow - Math.max(0, perfNow - r.detectedAt),
        now: epochNow,
      }
    })
    if (livebarOnMac) {
      const mirror =
        livebarMirrorRef.current ??
        (livebarMirrorRef.current = new LivebarPanel({
          render() {},
          pushToMenu(mirrorRows, segments) {
            void invoke('livebar_update', { rows: mirrorRows, segments }).catch((e) =>
              console.error('livebar_update failed:', e),
            )
          },
        }))
      mirror.update(rows, settingsRef.current.livebar.segments, epochNow)
    }
    void emit('livebar_rows', {
      rows,
      segments: settingsRef.current.livebar.segments,
      // The global accent rides every push (v2.1.0 PO round, #166): the
      // livebar page paints --accent from it, so a picked accent recolors
      // the panel too — no hardcoded blue outlives a red/green accent.
      accent: settingsRef.current.accent,
    })
  }, [livebarOnMac])
  useEffect(() => {
    if (!settings.livebar.enabled) return
    pushLivebarRows()
    const timer = window.setInterval(pushLivebarRows, 2000)
    return () => window.clearInterval(timer)
  }, [settings.livebar.enabled, settings.livebar.segments, settings.accent, agentsView, pushLivebarRows])

  // The tray menu / livebar row click (B2's `livebar_menu_click`): an agent
  // item OPENS the main window first (show + focus — the window may be
  // closed; the webview keeps running hidden, so this listener still fires),
  // then lands on the agent through F2's navigator (which clears the
  // unread marker). "Open Livebar" shows the panel near the cursor (the
  // backend command repositions). Reads through jumpToPanelRef so the
  // mount-time listener never goes stale.
  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    listen<{ kind?: string; panelId?: string }>('livebar_menu_click', (event) => {
      const p = event.payload ?? {}
      if (p.kind === 'agent' && typeof p.panelId === 'string' && p.panelId !== '') {
        const win = getCurrentWindow()
        void win
          .show()
          .then(() => win.setFocus())
          .catch((e) => console.error('livebar jump show failed:', e))
        jumpToPanelRef.current(p.panelId)
      } else if (p.kind === 'open') {
        void invoke('livebar_show_panel').catch((e) =>
          console.error('livebar_show_panel failed:', e),
        )
      }
    })
      .then((un) => {
        if (cancelled) un()
        else unlisten = un
      })
      .catch((e) => console.error('livebar_menu_click listener failed:', e))
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  // Quiet-check tick (working -> idle once output goes silent) plus pruning of
  // machines whose panel no longer exists in any open workspace (closing a
  // panel or workspace must not leak its machine). One interval for every
  // panel; 500ms is well under the machine's 2s quiet window.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const machines = machinesRef.current
      const live = new Set<string>()
      for (const ws of stateRef.current.workspaces) {
        if (!stateRef.current.openIds.includes(ws.id)) continue
        for (const pid of panelIdsOf(stateRef.current, ws.id)) live.add(pid)
      }
      // Prune backend-handle reports alongside the machines (#28): a closed
      // panel's entry must go so the map only ever describes live panels.
      // The presence NAME map (#128) follows its pty entry out.
      for (const pid of ptyIdsRef.current.keys()) {
        if (!live.has(pid)) {
          ptyIdsRef.current.delete(pid)
          setPresence((prev) => {
            if (!(pid in prev)) return prev
            const { [pid]: _gone, ...rest } = prev
            return rest
          })
        }
      }
      let changed = false
      const now = performance.now()
      for (const [panelId, machine] of machines) {
        if (!live.has(panelId)) {
          machines.delete(panelId)
          waitingPingGate.current.forget(panelId)
          // The unread records die with the panel too (PTY lifetime — plan
          // decision 3): a closed panel can never sit marked forever.
          setUnread((m) => forgetPanel(m, panelId))
          changed = true
          continue
        }
        const before = machine.status
        machine.onTick(now)
        if (machine.status !== before) changed = true
        // #76: a TICK-only entry into needs-attention IS the presence rule —
        // a known AI CLI quiet in the panel, waiting for its (first) prompt.
        // onCompletion enters NA only through applySignal, and that path
        // already pings via the backend's OSC notification, so no double-fire.
        // The gate keeps it ONE ping per waiting session (repaint cycles stay
        // silent); whether notifications are on at all is the backend's
        // app-wide mute flag — the single "Desktop notifications" toggle.
        // agentStatusEnabled only hides the dot, never the pings.
        if (machine.status === 'needs-attention' && before !== 'needs-attention') {
          if (waitingPingGate.current.canFire(panelId)) {
            waitingPingGate.current.markFired(panelId)
            const ws = stateRef.current
            const origin = panelOriginOf(ws, panelId)
            const loc = panelLocationOf(ws, panelId)
            // v2.1.0 PO round 6: the waiting ping is a desktop notification
            // about ONE panel, so the same "looking at it" rule gates it: a
            // panel of the viewed tab (focused window) fires no banner — the
            // user is staring at the very state the ping would announce. An
            // unfocused window's EMPTY viewed set never gates, so background
            // panels always ping (the completion path's backend gate applies
            // the identical rule via the published handle ids).
            if (origin != null && loc != null && !viewedPanelsRef.current.has(panelId)) {
              // The banner carries WHERE it came from: labels for the body,
              // ids for click-to-navigate (#76 follow-up).
              void invoke('notify_panel_needs_input', {
                target: {
                  workspace: origin.workspace,
                  panel: origin.panel,
                  workspaceId: loc.workspaceId,
                  tabId: loc.tabId,
                  panelId,
                },
              }).catch((e) => console.error('notify_panel_needs_input failed:', e))
            }
          }
        }
      }
      if (changed) {
        const snapshot: Record<string, AgentStatus> = {}
        for (const [panelId, machine] of machines) snapshot[panelId] = machine.status
        setStatuses(snapshot)
      }

      // Agent-status presence (model v2 / HITL 2026-08-25): every 4th tick
      // (~2s) ask the backend for each LOCAL panel's foreground program name
      // and feed the machines a known-CLI presence signal. The backend does
      // a process-table lookup (never reads terminal content); remote panels
      // are skipped — the local foreground is always the ssh client there.
      presenceTickCount.current += 1
      if (presenceTickCount.current % 4 === 0) {
        const localPanels = [...ptyIdsRef.current.entries()]
          .filter(([, entry]) => entry.kind === 'local')
          .map(([panelId, entry]) => ({ panelId, ptyId: entry.id }))
        if (localPanels.length > 0) {
          void invoke<{ panelId: string; process: string | null }[]>(
            'panel_processes',
            { panels: localPanels },
          )
            .then((answers) => {
              // The NAME map rides the same answers (#128): the closed-list
              // canonical name ("claude", …) is what the Agents View rows
              // show as the agent type; a non-CLI foreground removes the
              // panel's entry (the machines still get the boolean).
              let next = presenceRef.current
              let changed = false
              for (const answer of answers) {
                const name = aiCliNameOf(answer.process)
                if (name != null) {
                  if (next[answer.panelId] !== name) {
                    next = { ...next, [answer.panelId]: name }
                    changed = true
                  }
                } else if (answer.panelId in next) {
                  const { [answer.panelId]: _gone, ...rest } = next
                  next = rest
                  changed = true
                }
                applySignal(answer.panelId, 'presence', name != null)
              }
              if (changed) setPresence(next)
            })
            .catch((e) => console.error('panel_processes failed:', e))
        }
      }
    }, 500)
    return () => window.clearInterval(timer)
  }, [applySignal])

  // Click-to-navigate (#76 follow-up): a notification payload resolves to the
  // panel it came from and the shell dispatches there — activate the
  // workspace, its tab, then focus the exact pane. Fired ONLY by the
  // backend-reported `notification_activated` (#117: never by window focus).
  // Stable: setState only, so the listener never re-subscribes.
  const navigateToNotification = useCallback((raw: string) => {
    let parsed: {
      kind?: string
      ptyId?: number
      workspaceId?: string
      tabId?: string
      panelId?: string
    }
    try {
      parsed = JSON.parse(raw)
    } catch {
      return // our own payload; junk never crashes the shell
    }
    let target: NotificationTarget | null = null
    if (
      parsed.kind === 'waiting' &&
      parsed.workspaceId != null &&
      parsed.tabId != null &&
      parsed.panelId != null
    ) {
      target = {
        workspaceId: parsed.workspaceId,
        tabId: parsed.tabId,
        panelId: parsed.panelId,
      }
    } else if (parsed.kind === 'completion' && typeof parsed.ptyId === 'number') {
      // The completion path knows only the backend pty id — map it back to a
      // panel (the shell owns the panelId↔ptyId record), then locate it.
      for (const [panelId, entry] of ptyIdsRef.current) {
        if (entry.id !== parsed.ptyId) continue
        const loc = panelLocationOf(stateRef.current, panelId)
        if (loc != null) target = { ...loc, panelId }
        break
      }
    }
    if (target == null) return
    const t = target
    setState((prev) => {
      // openWorkspace (not a bare switch): it both activates and ensures the
      // workspace is open, the same path a sidebar row click takes.
      const ws = openWorkspace(prev, t.workspaceId)
      const tab = switchTab(ws, t.workspaceId, t.tabId)
      return focusPanel(tab, t.workspaceId, t.panelId)
    })
    // Linux's "Open" action button doesn't focus the window by itself — do it
    // explicitly. On macOS/Windows the banner click already activated us.
    void getCurrentWindow().setFocus()
  }, [])

  // The ONE navigation trigger (#117): the backend's `notification_activated`
  // — Linux's "Open" action button, or a Windows toast-activated relaunch
  // (single-instance argv → the newest posted payload). Window focus alone
  // NEVER navigates: it cannot tell a banner click from an ordinary alt-tab,
  // which is exactly the yank this issue removes.
  useEffect(() => {
    const unlistenActivated = listen<string>('notification_activated', (event) => {
      navigateToNotification(event.payload)
    })
    return () => {
      void unlistenActivated.then((f) => f())
    }
  }, [navigateToNotification])
  const resizeWorkspacePanel = (
    id: string,
    splitId: string,
    ratio: number,
    container: Container,
  ) => {
    setState(resizePanel(state, id, splitId, ratio, container))
  }
  const commitResize = () => {
    persist(stateRef.current)
  }

  return (
    // is-sidebar-collapsed (#39 follow-up): carried on the shell so the tab
    // bar can reserve room for the expand toggle seated before the tabs.
    // is-sidebar-resizing (drag resize): col-resize cursor + no text
    // selection for the whole shell while the edge is being dragged.
    // is-tab-fullscreen (2026-09-08): the fullscreen tab's terminal owns the
    // shell — the CSS hides the sidebar and every tab bar behind it.
    <div
      className={`shell${fullscreenTab != null ? ' is-tab-fullscreen' : ''}${
        collapsed ? ' is-sidebar-collapsed' : ''
      }${resizingSidebar ? ' is-sidebar-resizing' : ''}`}
    >
      {collapsed && (
        <button
          className="sidebar-expand"
          aria-label="Expand sidebar"
          title="Expand sidebar"
          onClick={() => setCollapsed(false)}
        >
          <IconLayoutSidebarLeftExpand />
        </button>
      )}
      {/* #39: the sidebar is ALWAYS mounted — collapsing animates its width to
          zero (is-collapsed) instead of unmounting, so the slide is possible.
          The drag handle (HITL 2026-08-30) sits on its right edge; a dragged
          width is applied inline ONLY while expanded, so it can never win
          against is-collapsed's width: 0. */}
      <aside
        className={collapsed ? 'sidebar is-collapsed' : resizingSidebar ? 'sidebar is-resizing' : 'sidebar'}
        style={!collapsed && appliedSidebarWidth != null ? { width: appliedSidebarWidth } : undefined}
        onContextMenu={(e) => openMenu(e, false)}
        onMouseDown={(e) => {
          if (isMenuPress(e)) openMenu(e, false)
        }}
        onClick={(e) => {
          // A click on the sidebar BACKGROUND (not on a row, button or
          // input) clears the multi-selection (#53) — the mouse-driven twin
          // of Escape.
          if (
            (e.target as HTMLElement).closest('.workspace-row, button, input') ==
            null
          ) {
            setSelectedIds([])
          }
        }}
      >
        {/* Drag handle on the right edge (HITL 2026-08-30): widen/narrow the
            sidebar. Separate gesture from collapse/expand; the width saves
            to settings.json on release (quickupdate 2026-09-12). */}
        {!collapsed && (
          <div
            className="sidebar-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            title="Drag to resize the sidebar"
            data-testid="sidebar-resizer"
            onPointerDown={onSidebarResizeStart}
            onPointerMove={onSidebarResizeMove}
            onPointerUp={onSidebarResizeEnd}
            onPointerCancel={onSidebarResizeEnd}
          />
        )}
        {/* Fixed-width inner column (#39): the sidebar animates its width;
            this wrapper holds 240px so contents never reflow mid-slide — it
            follows a dragged width so rows use the full sidebar. */}
        <div
          className="sidebar-inner"
          style={!collapsed && appliedSidebarWidth != null ? { width: appliedSidebarWidth } : undefined}
        >
          <div
            className="sidebar-header"
            onContextMenu={(e) => openMenu(e, true)}
            onMouseDown={(e) => {
              if (isMenuPress(e)) openMenu(e, true)
            }}
          >
            {/* The ☰ app menu (v2.3.0 plan F4, #83; PO rebuild round 1):
                Windows/Linux only — on macOS the native bar replaces it
                (the platform gate above), so the button is absent there.
                It sits BEFORE the umux wordmark, in the app's first row;
                the dropdown lists only the categories, each opening its
                flyout to the right. */}
            {menusPlatform === 'other' && (
              <div className="header-appmenu" ref={appMenuAnchorRef}>
                <button
                  className="icon-btn"
                  data-testid="app-menu-button"
                  aria-label="Application menu"
                  title="Application menu"
                  aria-haspopup="menu"
                  aria-expanded={appMenuOpen}
                  onClick={() => {
                    const r = appMenuAnchorRef.current?.getBoundingClientRect()
                    if (r != null) setAppMenuPos({ top: r.bottom + 4, left: r.left })
                    setAppMenuOpen((o) => !o)
                  }}
                >
                  <IconMenu2 />
                </button>
                {appMenuPop.mounted && appMenuPos != null && (
                  <AppMenuDropdown
                    closing={appMenuPop.closing}
                    pos={appMenuPos}
                    sections={appMenuSections}
                    checkedOf={appMenuCheckedOf}
                    onExecute={dispatchAppAction}
                    onClose={() => setAppMenuOpen(false)}
                    anchorRef={appMenuAnchorRef}
                  />
                )}
              </div>
            )}
            <div className="wordmark">
              <span>umux</span>
            </div>
            <div className="header-actions">
              <NotificationMuteButton muted={muted} onToggle={toggleMute} />
              <button
                className="icon-btn"
                aria-label="Settings"
                title="Settings"
                onClick={() => openSettings()}
              >
                <IconSettings />
              </button>
              {/* ONE create button (round 2, Adam): the "+" unfolds a small
                  dropdown offering workspace or group — same inline-field
                  pattern either way. */}
              <div className="header-create" ref={createMenuRef}>
                <button
                  className="icon-btn"
                  aria-label="Add workspace or group"
                  title="Add workspace or group"
                  onClick={() => setCreateMenuOpen((o) => !o)}
                >
                  <IconPlus />
                </button>
                {createMenuPop.mounted && (
                  <div
                    className={`create-dropdown${createMenuPop.closing ? ' is-closing' : ''}`}
                    role="menu"
                  >
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false)
                        startCreate()
                      }}
                    >
                      <IconPlus />
                      New workspace
                    </button>
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        setCreateMenuOpen(false)
                        startCreateGroup()
                      }}
                    >
                      <IconFolderPlus />
                      New group
                    </button>
                  </div>
                )}
              </div>
              <button
                className="icon-btn"
                aria-label="Collapse sidebar"
                title="Collapse sidebar"
                onClick={() => setCollapsed(true)}
              >
                <IconLayoutSidebarLeftCollapse />
              </button>
            </div>
          </div>

        {/* View switcher (#130, v2.0.0): [Local][Agents] above the workspace
            list, below the app chrome. #152 (PO round 4): the switcher is an
            OPT-IN affordance — placement "off" (the default) renders NOTHING
            here, not even the [Local] tab: the sidebar is byte-identical to
            the pre-v2.0.0 app. #152 (PO round 2, v2.1.0): "docked" renders
            NOTHING here either — the split's top tab is gone, the Local
            section speaks through its own header below (collapse + rename),
            so only "separate" mounts the nav, with both tabs. No SSH tab:
            the PO removed the coming-soon placeholder (2026-12-14) — v2.5.0
            slots its tab in without touching the switcher again. Every label
            renames in place (double-click / context menu) and persists
            through B1's switcherLabels. */}
        {settings.agentsViewPlacement === 'separate' && (
          <nav
            className="view-switcher"
            aria-label="Sidebar views"
            data-testid="view-switcher"
          >
          {(
            [
              { key: 'local' as SidebarView, visible: true },
              {
                key: 'agents' as SidebarView,
                visible: settings.agentsViewPlacement === 'separate',
              },
            ] as Array<{ key: SidebarView; visible: boolean }>
          )
            .filter((t) => t.visible)
            .map((t) => (
              <button
                key={t.key}
                aria-pressed={sidebarView === t.key}
                className={`view-tab${sidebarView === t.key ? ' is-active' : ''}`}
                data-testid={`view-tab-${t.key}`}
                onClick={() => setSidebarView(t.key)}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  startSwitcherRename(t.key)
                }}
                onContextMenu={(e) => openSwitcherMenu(e, t.key)}
                onMouseDown={(e) => {
                  if (isMenuPress(e)) openSwitcherMenu(e, t.key)
                }}
              >
                {editingSwitcher === t.key ? (
                  <input
                    className="text-input switcher-rename"
                    aria-label={`Rename ${settings.switcherLabels[t.key]} view`}
                    autoFocus
                    value={editSwitcherLabel}
                    onChange={(e) => setEditSwitcherLabel(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitSwitcherRename(t.key)
                      if (e.key === 'Escape') {
                        setEditingSwitcher(null)
                        setEditSwitcherLabel('')
                      }
                    }}
                    onBlur={() => commitSwitcherRename(t.key)}
                  />
                ) : (
                  <span className="view-tab-label">
                    {settings.switcherLabels[t.key]}
                  </span>
                )}
              </button>
            ))}
          </nav>
        )}

        {sidebarView === 'local' && (
          <>
        {/* The creation form is the Local section's content too — a minimized
            section keeps it folded (the draft survives; expanding returns
            it). #152 PO round 2, v2.1.0. */}
        {creatingKind != null && !dockedLocalCollapsed && (
          <div className="create-form">
            <input
              className="text-input"
              aria-label={creatingKind === 'group' ? 'New group name' : 'New workspace name'}
              autoFocus
              value={draftName}
              placeholder={creatingKind === 'group' ? 'group name' : 'workspace name'}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreate()
                if (e.key === 'Escape') cancelCreate()
              }}
            />
            <button className="btn-primary" onClick={handleCreate}>
              Create
            </button>
            {/* #37: a visible way out of the creation form — same path as
                Escape, for when the keyboard is not the instinct. */}
            <button
              className="icon-btn"
              aria-label="Cancel creating"
              title="Cancel"
              onClick={cancelCreate}
            >
              <IconX />
            </button>
          </div>
        )}

        {/* #152 (PO HITL fix): with the docked split, the Local section wears
            the Agents section's design — the same dark header bar opens it.
            #152 (PO round 2, v2.1.0): the header is now the section's LIVE
            affordance — a click MINIMIZES the workspace list (per-session
            state, the dock takes the freed height) and the context menu
            (right-click / Ctrl+click) or a double-click renames the section
            through the SAME switcherLabels.local the switcher tabs rename
            (the docked placement has no top tab anymore, so this header IS
            the label's entry point). The chevron mirrors the Agents
            header's language (is-open = expanded). Placement off/separate
            never mounts this, keeping their sidebar byte-identical. */}
        {settings.agentsViewPlacement === 'docked' &&
          (editingSwitcher === 'local' ? (
            <div className="agents-header" data-testid="local-header">
              <input
                className="text-input switcher-rename"
                aria-label={`Rename ${settings.switcherLabels.local} section`}
                autoFocus
                value={editSwitcherLabel}
                onChange={(e) => setEditSwitcherLabel(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitSwitcherRename('local')
                  if (e.key === 'Escape') {
                    setEditingSwitcher(null)
                    setEditSwitcherLabel('')
                  }
                }}
                onBlur={() => commitSwitcherRename('local')}
              />
            </div>
          ) : (
            <button
              type="button"
              className="agents-header"
              data-testid="local-header"
              aria-expanded={!dockedLocalCollapsed}
              onClick={() => setLocalCollapsed((v) => !v)}
              onDoubleClick={(e) => {
                e.stopPropagation()
                startSwitcherRename('local')
              }}
              onContextMenu={(e) => openSwitcherMenu(e, 'local')}
              onMouseDown={(e) => {
                if (isMenuPress(e)) openSwitcherMenu(e, 'local')
              }}
            >
              <span className="agents-header__title">
                {truncateLabel(settings.switcherLabels.local, 22)}
              </span>
              <IconChevronDown
                className={`agents-header__chevron${dockedLocalCollapsed ? '' : ' is-open'}`}
              />
            </button>
          ))}
        {/* position: relative (CSS) — the live drag line anchors here. */}
        {/* #152: under the docked split the list itself picks up the
            is-agents-styled field — the Agents rows' spacing and type ramp
            (see app.css) — while every row keeps its own structure.
            #152 (PO round 2, v2.1.0): the Local header's minimize unmounts
            the list (the same unmounted state the separate view already
            exercises); the dock takes the freed height below. */}
        {!dockedLocalCollapsed && (
        <ul
          className={`workspace-list${
            settings.agentsViewPlacement === 'docked' ? ' is-agents-styled' : ''
          }`}
          ref={listRef}
        >
          {/* Boot skeletons (quickupdate 2026-11-18): a handful of placeholder
              rows for the fractions of a second before the store lands — the
              rail never looks broken-empty during a cold start. Decorative
              (aria-hidden), inert (no pointer events, no test ids the rest of
              the shell could ever trip over). */}
          {!booted &&
            Array.from({ length: 5 }, (_, i) => (
              <li
                key={`boot-skeleton-${i}`}
                className="workspace-row skeleton-row"
                aria-hidden="true"
              >
                <span className="skeleton-dot" />
                <span className="skeleton-line" style={{ width: `${78 - i * 9}%` }} />
              </li>
            ))}
          {/* The sidebar renders the FLATTENED tree (#48): groups and their
              workspaces interleaved in the shared order, depth driving the
              indentation. */}
          {flattenSidebar(state).map((entry) =>
            entry.kind === 'group' ? (
              <li
                key={entry.group.id}
                data-testid={`group-row-${entry.group.id}`}
                data-node-id={entry.group.id}
                data-testid-collapse={entry.group.collapsed === true ? 'collapsed' : undefined}
                className={`workspace-row group-row ${
                  sideDrop?.intoGroupId === entry.group.id ? 'is-drop-target' : ''
                } ${drag?.kind === 'sidebar' && drag.ids.includes(entry.group.id) ? 'is-dragged' : ''} ${
                  selectedIds.includes(entry.group.id) ? 'is-selected' : ''
                }`}
                style={
                  entry.depth > 0 ? { paddingLeft: 8 + entry.depth * 16 } : undefined
                }
                onPointerDown={(e) => beginSidebarDrag(e, entry.group.id)}
                onClick={(e) => {
                  // A drag's trailing click must not toggle the group.
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false
                    return
                  }
                  // The multi-select modifier (#53) toggles the row in the
                  // selection instead of toggling collapse. The ACTIVE
                  // workspace is default-selected (HITL): an empty selection
                  // seeds with it, so "I'm in ws-1 and click a group" holds
                  // both.
                  if (isMultiSelectModifier(e)) {
                    setSelectedIds((prev) =>
                      prev.length === 0 && state.activeId != null
                        ? [state.activeId, entry.group.id]
                        : toggleInSelection(prev, entry.group.id),
                    )
                    return
                  }
                  setSelectedIds([])
                  // Click toggles collapse IN PLACE (#50) — the flag lives in
                  // the tree (persisted), never in transient UI state.
                  persist(toggleCollapse(stateRef.current, entry.group.id))
                }}
                onContextMenu={(e) =>
                  openMenu(e, false, undefined, undefined, entry.group.id)
                }
                onMouseDown={(e) => {
                  if (isMenuPress(e)) {
                    openMenu(e, false, undefined, undefined, entry.group.id)
                  }
                }}
              >
                {editingGroupId === entry.group.id ? (
                  <input
                    className="text-input"
                    aria-label="Rename group"
                    autoFocus
                    value={editGroupName}
                    onChange={(e) => setEditGroupName(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitGroupRename(entry.group.id)
                      if (e.key === 'Escape') setEditingGroupId(null)
                    }}
                  />
                ) : (
                  <>
                    {/* #52 (Adam's fix): the pin glyph comes BEFORE the
                        folder — a pinned group reads as "pinned, then what
                        kind of node" left to right. */}
                    {entry.group.pinned === true && <IconPinned className="row-pin" />}
                    {/* The folder state doubles as the collapse indicator
                        (#50, Adam's fix): FILLED when the group is collapsed,
                        outline when expanded — same shape, one glance. */}
                    {/* Group color (#70 HITL round): the FOLDER icon is the
                        whole color marker — tinted with the chosen color,
                        no square, no edge. */}
                    {entry.group.collapsed === true ? (
                      <IconFolderFilled
                        className="row-folder"
                        style={
                          entry.group.color != null
                            ? { color: entry.group.color }
                            : undefined
                        }
                      />
                    ) : (
                      <IconFolder
                        className="row-folder"
                        style={
                          entry.group.color != null
                            ? { color: entry.group.color }
                            : undefined
                        }
                      />
                    )}
                    <span className="workspace-name">{entry.group.name}</span>
                    {/* Collapsed-group badge (#50): `● N` — how many
                        workspaces in the group's subtree have at least one
                        ACTIVE agent (working, or finished and WAITING for
                        you), aggregated from the same per-panel statuses the
                        chips render (OSC untouched). Hidden entirely when
                        nothing is active. */}
                    {entry.group.collapsed === true &&
                      activeAgentCount(stateRef.current, entry.group.id, statuses) >
                        0 && (
                        <span
                          className="group-badge"
                          data-testid={`group-badge-${entry.group.id}`}
                        >
                          ●{' '}
                          {activeAgentCount(stateRef.current, entry.group.id, statuses)}
                        </span>
                      )}
                    <div className="row-actions">
                      {/* #71 HITL round: the group's inline rename pencil is
                          GONE too — the group menu's "Rename group" is the
                          single rename entry point (same inline edit). */}
                      {/* Delete group (#51): the destructive subtree delete
                          lives behind the shared confirmation — a BARE group
                          (nothing inside) deletes outright, anything else
                          asks with the affected-workspace count and a
                          live-process warning. */}
                      <button
                        className="icon-btn"
                        aria-label={`Delete group ${entry.group.name}`}
                        title="Delete group"
                        onClick={(e) => {
                          e.stopPropagation()
                          requestDeleteGroup(entry.group.id)
                        }}
                      >
                        <IconX />
                      </button>
                    </div>
                  </>
                )}
              </li>
            ) : (
              <li
                key={entry.workspace.id}
                data-testid={`workspace-row-${entry.workspace.id}`}
                data-node-id={entry.workspace.id}
                className={`workspace-row ${
                  entry.workspace.id === state.activeId ? 'is-active' : ''
                } ${drag?.kind === 'sidebar' && drag.ids.includes(entry.workspace.id) ? 'is-dragged' : ''} ${
                  selectedIds.includes(entry.workspace.id) ? 'is-selected' : ''
                }`}
                style={{
                  ...(entry.depth > 0
                    ? { paddingLeft: 8 + entry.depth * 16 }
                    : {}),
                  // Active edge in the workspace's chosen color (#69): ONLY
                  // while this row is the active one — an inactive colored
                  // row keeps no override, and an uncolored row keeps the
                  // default accent. The color feeds the row's ::before rail
                  // through the --row-rail-color custom property (the rail
                  // is a straight full-height bar, not the border-left).
                  ...(entry.workspace.color != null &&
                  entry.workspace.id === state.activeId
                    ? ({ '--row-rail-color': entry.workspace.color } as CSSProperties)
                    : {}),
                }}
                onPointerDown={(e) => beginSidebarDrag(e, entry.workspace.id)}
                onClick={(e) => {
                  // A drag's trailing click must not activate the row.
                  if (suppressClickRef.current) {
                    suppressClickRef.current = false
                    return
                  }
                  // The multi-select modifier (#53) toggles the row in the
                  // selection instead of activating the workspace. The
                  // ACTIVE workspace is default-selected (HITL): an empty
                  // selection seeds with it, so "I'm in ws-1 and click ws-2
                  // and ws-3" selects all three. Clicking the active row
                  // itself just selects it.
                  if (isMultiSelectModifier(e)) {
                    setSelectedIds((prev) => {
                      if (prev.length === 0) {
                        const active = state.activeId
                        if (active == null || active === entry.workspace.id) {
                          return [entry.workspace.id]
                        }
                        return [active, entry.workspace.id]
                      }
                      return toggleInSelection(prev, entry.workspace.id)
                    })
                    return
                  }
                  // A plain click activates (quickupdate 2026-09-17, Adam:
                  // the row keeps its single-click open — ONLY the folder
                  // line under it moved to double-click).
                  setSelectedIds([])
                  setState(openWorkspace(state, entry.workspace.id))
                }}
                onContextMenu={(e) => openMenu(e, false, entry.workspace.id)}
                // Same hover-pulled ports tooltip as tab rows (#42, round 2):
                // the workspace aggregates EVERY tab it holds into one union,
                // anchored to the sidebar's right wall (round 3).
                onMouseEnter={(e) =>
                  openPortsTip(
                    e,
                    `ws:${entry.workspace.id}`,
                    entry.workspace.tabs ?? [],
                    'right',
                  )
                }
                // HITL 2026-09-10: the tooltip must appear wherever the
                // pointer is over the row, not only when it entered through
                // the name line — a webview can swallow the enter crossing a
                // child boundary, so the first MOVE inside the row re-arms
                // the pull. Same row key ⇒ no re-query; a tip already open
                // for this row is just held (moving between the row and the
                // tooltip survives the grace window on both sides).
                onMouseMove={(e) => {
                  if (portsTip?.key === `ws:${entry.workspace.id}`) {
                    holdPortsTip()
                    return
                  }
                  openPortsTip(
                    e,
                    `ws:${entry.workspace.id}`,
                    entry.workspace.tabs ?? [],
                    'right',
                  )
                }}
                onMouseLeave={closePortsTip}
                onMouseDown={(e) => {
                  if (isMenuPress(e)) openMenu(e, false, entry.workspace.id)
                }}
              >
                {editingId === entry.workspace.id ? (
                  <input
                    className="text-input"
                    aria-label="Rename workspace"
                    autoFocus
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(entry.workspace.id)
                      if (e.key === 'Escape') setEditingId(null)
                    }}
                  />
                ) : (
                  <>
                    {/* Two-line row (#47): the name gets its OWN line and the
                        agent-status chips a second line BELOW it — chips wrap
                        among themselves and can never obscure or squeeze the
                        name at any sidebar width. */}
                    <div className="row-main">
                      <div className="row-name-line">
                        {/* #37: pinned workspaces carry a pin glyph; the
                            pinned group always leads its siblings. On a
                            colored one (#69 HITL round) the pin IS the color
                            marker — tinted, NO square; the square only shows
                            on an UNPINNED colored workspace. */}
                        {entry.workspace.pinned === true && (
                          <IconPinned
                            className="row-pin"
                            style={
                              entry.workspace.color != null
                                ? { color: entry.workspace.color }
                                : undefined
                            }
                          />
                        )}
                        {entry.workspace.color != null &&
                          entry.workspace.pinned !== true && (
                            <span
                              className="row-color-dot"
                              style={{ background: entry.workspace.color }}
                              aria-hidden="true"
                            />
                          )}
                        <span className="workspace-name">{entry.workspace.name}</span>
                        {/* Unread badge (#56): a dot on the row while any of
                            the workspace's panels waits unread — the same
                            pure conjunction the pane ring and the tab badge
                            render from. A badge, NOT a status chip: chips
                            keep their own block below. */}
                        {panelIdsOf(state, entry.workspace.id).some((pid) =>
                          unreadVisible(unread, pid, statuses[pid], viewedPanels.has(pid)),
                        ) && (
                          <span
                            className="row-unread-badge"
                            data-testid={`row-unread-${entry.workspace.id}`}
                            title="Unread agent activity"
                          />
                        )}
                      </div>
                      {/* Chip ownership (HITL round 2): when folder lines are
                          on, the chips live INSIDE those lines — the classic
                          block stays only for folders-off, so a row never
                          shows the status twice. */}
                      {settings.agentStatusEnabled &&
                        !settings.showTabFolders &&
                        state.openIds.includes(entry.workspace.id) &&
                        (() => {
                          // One chip per panel, the ACTIVE panel's chip first
                          // with the bigger dot (HITL round 5: the big dot
                          // marks the terminal you're in — switching panel
                          // focus moves it), the remaining panels' statuses
                          // as minis below. Since the #37 rework this covers
                          // EVERY tab's panes — all of a workspace's statuses
                          // live here, on its row (Adam's call: tabs stay
                          // clean, no chips on the tab bar).
                          const pids = panelIdsOf(state, entry.workspace.id)
                          if (pids.length === 0) return null
                          const activePid =
                            activePanelOf(state, entry.workspace.id) ?? pids[0]
                          // Fixed chip order (panel tree order) — chips never
                          // move when focus changes; ONLY the active panel's
                          // dot grows (mini -> full), exactly where that
                          // panel's chip sits (HITL round 7).
                          return (
                            <span className="workspace-statuses">
                              {pids.map((pid) => (
                                <AgentStatusIndicator
                                  key={pid}
                                  status={statuses[pid] ?? 'idle'}
                                  mini={pid !== activePid}
                                />
                              ))}
                            </span>
                          )
                        })()}
                      {/* #81 (v1.6.0): chip + folder lines under the row.
                          Agent status ON → every tab keeps its own line and
                          its own chip (nothing merges — each line carries
                          that tab's live status). Agent status OFF → tabs
                          sharing a folder merge into ONE line (quickupdate
                          2026-09-12, Adam). A chip-only line (SSH / no cwd)
                          always stays per tab. The folder shows its TAIL
                          (parent/target, formatFolderTail) so the row reads
                          "which folder" — the full path lives on the
                          tooltip; double-clicking the folder opens it in the
                          system file explorer (opener plugin, HITL round).
                          Gesture history: quickupdate 2026-09-17 moved the
                          open to a double-click and left the single click a
                          no-op; #116 (2026-10-20) brings the single click
                          back as the row's own gesture — SELECT the
                          workspace — so the folder line behaves like the
                          row above it everywhere but the open. */}
                      {settings.showTabFolders &&
                        state.openIds.includes(entry.workspace.id) &&
                        (() => {
                          const activePid =
                            activePanelOf(state, entry.workspace.id) ??
                            panelIdsOf(state, entry.workspace.id)[0]
                          return tabFolderLines(
                            state,
                            statuses,
                            settings.sessionRestoreEnabled,
                            settings.agentStatusEnabled,
                          )[entry.workspace.id]?.map((line) => (
                            <span
                              // #121: a split tab yields one line PER PANEL —
                              // the key and testid must carry the panel id
                              // too, or two lines of one tab would collide.
                              key={`${line.tabId}:${line.panelId}`}
                              className="workspace-folder-line"
                              data-testid={`folder-line-${entry.workspace.id}-${line.tabId}-${line.panelId}`}
                            >
                              {settings.agentStatusEnabled && (
                                <AgentStatusIndicator
                                  status={line.status}
                                  mini={line.panelId !== activePid}
                                />
                              )}
                              {line.folder == null ? (
                                <span className="workspace-folder-line__folder" />
                              ) : (
                                <button
                                  type="button"
                                  className="workspace-folder-line__folder"
                                  title={line.folder}
                                  // A single click SELECTS the workspace
                                  // (#116, 2026-10-20) — the same plain-click
                                  // activation the row performs (empty the
                                  // multi-selection, open the workspace).
                                  // stopPropagation stays: the row's onClick
                                  // must not also fire (it would repeat the
                                  // activation). The drag guard is mirrored
                                  // too — a drag's trailing click must not
                                  // activate, and the row never sees this
                                  // click to guard it itself.
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    if (suppressClickRef.current) {
                                      suppressClickRef.current = false
                                      return
                                    }
                                    setSelectedIds([])
                                    setState(openWorkspace(state, entry.workspace.id))
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation()
                                    // The double-click opens the folder AND
                                    // activates the workspace (HITL round 2's
                                    // coupling, now carried by this handler —
                                    // the row has no onDoubleClick of its
                                    // own). openPath shows the folder's
                                    // CONTENTS; if the opener call fails
                                    // (older binary without the open-path
                                    // ACL), reveal the folder in its parent
                                    // instead — same explorer, the folder
                                    // just arrives selected.
                                    setSelectedIds([])
                                    setState(openWorkspace(state, entry.workspace.id))
                                    const folder = line.folder as string
                                    openPath(folder).catch((err) => {
                                      console.error('open folder failed:', err)
                                      revealItemInDir(folder).catch((err2) =>
                                        console.error('reveal folder failed:', err2),
                                      )
                                    })
                                  }}
                                >
                                  {formatFolderTail(line.folder)}
                                </button>
                              )}
                            </span>
                          ))
                        })()}
                    </div>
                    <div className="row-actions">
                      {/* #98 / v1.5.0: the inline rename pencil is GONE from
                          workspace rows — the context menu's "Rename
                          workspace" is the single rename entry point (it
                          drives the same inline edit). Group rows keep their
                          pencil. HITL round: the row's × is the DELETE —
                          nothing is left behind, behind the shared
                          confirmation. */}
                      <button
                        className="icon-btn"
                        aria-label={`Delete ${entry.workspace.name}`}
                        title="Delete workspace"
                        onClick={(e) => {
                          e.stopPropagation()
                          setPendingDelete({
                            id: entry.workspace.id,
                            name: entry.workspace.name,
                          })
                        }}
                      >
                        <IconX />
                      </button>
                    </div>
                  </>
                )}
              </li>
            ),
          )}
          {state.workspaces.length === 0 && (
            <li className="empty-hint">No workspaces yet.</li>
          )}
          {/* Live insertion line (round 3): follows the pointer while a
              sidebar row drags; a group's middle zone highlights the row
              instead (the drop FILES into it), so no line then. */}
          {drag?.kind === 'sidebar' && sideDrop?.lineTop != null && (
            <div
              className="drag-line"
              style={{ top: dropLineInList(sideDrop.lineTop, drag.listTop, drag.listScroll) }}
            />
          )}
        </ul>
        )}
        {/* Docked Agents View (#128/#129/#135, v2.0.0 / plan F5): a section
            at the bottom of the Local view. NO placement off — this whole
            block only mounts when the setting says docked, so the default
            sidebar stays byte-identical. The dark AGENTS header is collapsed
            by default; its chevron (+count) appears only while agents RUN,
            and an empty section is just the header line — no EmptyState
            anywhere. The top edge is the vertical drag-resizable split; its
            height persists through agentsViewSplitHeight. #152 (PO round 2,
            v2.1.0): with the Local section minimized the dock grows to fill
            the sidebar (is-solo) and the persisted height steps aside — the
            body flexes to the freed space until Local expands again. */}
        {settings.agentsViewPlacement === 'docked' && (
          <div
            className={`agents-dock${resizingAgentsDock ? ' is-resizing' : ''}${
              dockedLocalCollapsed ? ' is-solo' : ''
            }`}
            data-testid="agents-dock"
          >
            <div
              className="agents-dock-resizer"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize Agents View"
              title="Drag to resize the Agents View"
              data-testid="agents-dock-resizer"
              onPointerDown={onAgentsDockResizeStart}
              onPointerMove={onAgentsDockResizeMove}
              onPointerUp={onAgentsDockResizeEnd}
              onPointerCancel={onAgentsDockResizeEnd}
            />
            <button
              type="button"
              className="agents-header"
              data-testid="agents-header"
              aria-expanded={agentsExpanded && agentsView.rows.length > 0}
              onClick={() => {
                // An empty section toggles nothing — the header line alone
                // is the whole story then.
                if (agentsView.rows.length > 0) setAgentsExpanded((v) => !v)
              }}
            >
              <span className="agents-header__title">AGENTS</span>
              {agentsView.rows.length > 0 && (
                <>
                  <span className="agents-header__count">{agentsView.rows.length}</span>
                  <IconChevronDown
                    className={`agents-header__chevron${agentsExpanded ? ' is-open' : ''}`}
                  />
                </>
              )}
            </button>
            {agentsExpanded && agentsView.rows.length > 0 && (
              <div
                className="agents-dock-body"
                // Solo (Local minimized): the inline height steps aside so
                // the is-solo flex rule fills the whole dock with rows.
                style={dockedLocalCollapsed ? undefined : { height: appliedAgentsDockHeight }}
              >
                <AgentsRowList
                  rows={agentsView.rows}
                  spanWorkspaces={agentsSpanWorkspaces}
                  activePanelId={viewedPanelId}
                  onJump={jumpToPanel}
                  testPrefix="agents-dock"
                />
              </div>
            )}
          </div>
        )}
          </>
        )}
        {/* The separate Agents view (#128/#135): a full view behind the
            [Agents] switcher tab (the tab only exists in this placement).
            The same rows the docked section renders — F3's model through the
            shared row list — and the same no-empty-state rule: an empty
            view is just the empty container. #152: gated on the placement
            itself too — placement "off" never renders this view, even for a
            sidebarView the clamp effect has not caught up with yet. */}
        {settings.agentsViewPlacement === 'separate' && sidebarView === 'agents' && (
          <div className="sidebar-view agents-separate" data-testid="agents-view">
            {agentsView.rows.length > 0 && (
              <AgentsRowList
                rows={agentsView.rows}
                spanWorkspaces={agentsSpanWorkspaces}
                activePanelId={viewedPanelId}
                onJump={jumpToPanel}
                testPrefix="agents-view"
              />
            )}
          </div>
        )}
        {/* SSH (#151, PO 2026-12-14): nothing renders behind a removed
            switcher tab — v2.5.0 adds the view together with its tab. */}
        </div>
      </aside>

      <main className="main">
        {fallbackMessage && (
          <div className="fallback-banner" role="alert">
            <span>{fallbackMessage}</span>
            <button
              className="fallback-dismiss"
              aria-label="Dismiss warning"
              title="Dismiss"
              onClick={() => setFallbackMessage(null)}
            >
              <IconX />
            </button>
          </div>
        )}
        {/* `.panels` is the positioning context for the absolute `.panel`s
            (that used to be `.main` itself). */}
        <div className="panels">
          {state.workspaces.length === 0 && creatingKind == null ? (
            <EmptyState onCreate={startCreate} />
          ) : null}
          {state.workspaces
          .filter((ws) => state.openIds.includes(ws.id))
          .map((ws) => {
            const isActive = ws.id === state.activeId
            const activeTab = activeTabOf(state, ws.id)
            return (
              <div
                key={ws.id}
                data-testid={`panel-${ws.id}`}
                className={`panel ${isActive ? '' : 'is-hidden'}`}
                data-split-orientation={
                  activeTab?.layout.kind === 'split'
                    ? activeTab.layout.orientation
                    : undefined
                }
              >
                {/* Terminal tabs (#37 rework, Adam's correction): tabs are
                    the separate terminal WINDOWS of THIS workspace — a
                    workspace is the project, tabs are the terminals open in
                    it, and a tab's area splits into panes. Each workspace
                    renders its own bar; switching tabs keeps every shell
                    mounted (hidden panes below). No status chips here —
                    agent statuses stay on the workspace rows in the
                    sidebar, covering every tab's panes. */}
                <div
                  className="tab-bar"
                  role="tablist"
                  aria-label={`${ws.name} terminals`}
                  data-testid={`tab-bar-${ws.id}`}
                >
                  {(sortTabsPinnedFirst(ws.tabs ?? [])).map((tab, i) => {
                    const tabActive = tab.id === activeTab?.id
                    const only = (ws.tabs ?? []).length <= 1
                    const editing = editingTab?.wsId === ws.id && editingTab.tabId === tab.id
                    const label = tab.name ?? `Tab ${i + 1}`
                    // Tab unread badge (#56): any of the tab's panes is
                    // unread — the mark, the live needs-attention status and
                    // the not-viewed answer all read from the same pure rule
                    // the pane ring uses (v2.1.0 PO round 5: the viewed set =
                    // the active tab of the active workspace while the window
                    // is focused, so the badge hides the moment the user is
                    // IN the tab). A badge, NOT a status chip (the chips stay
                    // on the workspace rows, #37 rule).
                    const tabUnread = leafIds(tab.layout).some((pid) =>
                      unreadVisible(unread, pid, statuses[pid], viewedPanels.has(pid)),
                    )
                    return (
                      <div
                        key={tab.id}
                        role="tab"
                        aria-selected={tabActive}
                        data-testid={`tab-${ws.id}-${tab.id}`}
                        data-tab-id={tab.id}
                        className={`tab ${tabActive ? 'is-active' : ''} ${
                          drag?.kind === 'tab' && drag.ids.includes(tab.id) ? 'is-dragged' : ''
                        } ${tabSelection?.ids.includes(tab.id) ? 'is-selected' : ''}`}
                        // Active tab edge (#70): the accent is the TOP strip
                        // (.tab.is-active::before) — a colored active tab
                        // recolors that strip through --tab-strip-color; an
                        // inactive one keeps no strip at all.
                        style={
                          tab.color != null && tabActive
                            ? ({ '--tab-strip-color': tab.color } as CSSProperties)
                            : undefined
                        }
                        // Live pointer drag reorder (round 3; same-workspace
                        // only, #45 semantics): press, move, release — the
                        // line follows the pointer between tabs.
                        onPointerDown={(e) => beginTabDrag(e, ws.id, tab.id)}
                        // Listening ports (#42): the custom hover tooltip
                        // replaced the native title here — showing BOTH
                        // would be two competing tooltips over one row.
                        onMouseEnter={(e) => openPortsTip(e, tab.id, [tab])}
                        onMouseLeave={closePortsTip}
                        onClick={(e) => {
                          // A drag's trailing click must not switch tabs.
                          if (suppressClickRef.current) {
                            suppressClickRef.current = false
                            return
                          }
                          // Multi-select (#106): the platform modifier (Ctrl;
                          // Cmd on macOS) toggles the tab in the selection
                          // instead of switching. A modifier click in a
                          // DIFFERENT workspace than the live selection
                          // starts a fresh one — cross-workspace selection is
                          // out of scope.
                          if (isMultiSelectModifier(e)) {
                            setTabSelection((prev) => {
                              const base = prev?.wsId === ws.id ? prev : null
                              const ids = toggleTabInSelection(base?.ids ?? [], tab.id)
                              return ids.length === 0
                                ? null
                                : { wsId: ws.id, ids, anchor: tab.id }
                            })
                            return
                          }
                          // Shift+click (#106): the range anchor..clicked
                          // REPLACES the selection; the anchor stays so the
                          // next Shift+click extends further. Without a live
                          // selection the anchor is the active tab.
                          if (e.shiftKey) {
                            setTabSelection((prev) => {
                              const anchor =
                                prev?.wsId === ws.id
                                  ? (prev.anchor ?? tab.id)
                                  : (activeTab?.id ?? tab.id)
                              const ids = rangeTabSelection(
                                (ws.tabs ?? []).map((t) => t.id),
                                anchor,
                                tab.id,
                              )
                              return { wsId: ws.id, ids, anchor }
                            })
                            return
                          }
                          // Plain click (#106, HITL 2026-10-17): a SELECTED
                          // tab toggles OFF — the multi-select reflex ("ten
                          // tab ma się przestać zaznaczać"): the click may
                          // not yank focus, and the rest of the selection
                          // stays. An unselected tab activates and clears,
                          // exactly as before.
                          const selNow = tabSelectionRef.current
                          if (
                            selNow != null &&
                            selNow.wsId === ws.id &&
                            selNow.ids.includes(tab.id)
                          ) {
                            const ids = toggleTabInSelection(selNow.ids, tab.id)
                            setTabSelection(
                              ids.length === 0
                                ? null
                                : { wsId: ws.id, ids, anchor: tab.id },
                            )
                            return
                          }
                          setTabSelection(null)
                          setState(switchTab(state, ws.id, tab.id))
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          startTabRename(ws.id, tab.id, tab.name)
                        }}
                        onContextMenu={(e) => openMenu(e, false, ws.id, tab.id)}
                        onMouseDown={(e) => {
                          // A right-press must open the menu WITHOUT letting
                          // WebKit start a text selection of the tab title
                          // (HITL: right-click highlighted the label).
                          if (isMenuPress(e)) {
                            e.preventDefault()
                            // A menu press during a live selection acts ON
                            // the selection (#106, HITL 2026-10-17): it never
                            // collapses it, and a press on a tab OUTSIDE the
                            // selection JOINS it — so every right-click while
                            // selecting offers the batch actions. Only a
                            // selection-less press keeps the old semantics:
                            // activate the tab, single menu.
                            const sel = tabSelectionRef.current
                            if (sel != null && sel.wsId === ws.id && sel.ids.length > 0) {
                              const ids = sel.ids.includes(tab.id)
                                ? sel.ids
                                : toggleTabInSelection(sel.ids, tab.id)
                              setTabSelection({ wsId: ws.id, ids, anchor: tab.id })
                            } else {
                              setTabSelection(null)
                              setState(switchTab(state, ws.id, tab.id))
                            }
                            openMenu(e, false, ws.id, tab.id)
                          }
                        }}
                      >
                        {/* Colored tab square dot (#70 HITL round): only on
                            an UNPINNED tab — the pinned rebuild (v2.3.0)
                            moved the color marker onto the trailing pin. */}
                        {tab.color != null && tab.pinned !== true && (
                          <span
                            className="tab-color-dot"
                            style={{ background: tab.color }}
                            aria-hidden="true"
                          />
                        )}
                        {editing ? (
                          <input
                            className="tab-rename"
                            aria-label="Rename tab"
                            autoFocus
                            value={editTabName}
                            onChange={(e) => setEditTabName(e.target.value)}
                            // The current name is visible AND pre-selected —
                            // typing replaces it outright, arrows/Escape edit
                            // it in place.
                            onFocus={(e) => e.currentTarget.select()}
                            onClick={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitTabRename(ws.id, tab.id)
                              if (e.key === 'Escape') cancelTabRename()
                            }}
                            onBlur={() => commitTabRename(ws.id, tab.id)}
                          />
                        ) : (
                          <>
                            <span className="tab-name">{truncateLabel(label, 12)}</span>
                            {/* Unread badge (#56): a dot after the name while
                                any pane of this tab waits unread — clears the
                                moment the panel is viewed (F1's model). */}
                            {tabUnread && (
                              <span
                                className="tab-unread-badge"
                                data-testid={`tab-unread-${tab.id}`}
                                aria-label={`${label} has unread agent activity`}
                                title="Unread agent activity"
                              />
                            )}
                            {/* Git branches (#41, HITL rework 2026-08-27):
                                ONE per panel of this tab — a split shows as
                                many as its splits — and the FOCUSED panel's
                                branch is bold (.tab-branch.is-focused), never
                                larger. Entries without a repository render
                                nothing: no placeholder, ever. */}
                            {/* #80 (v1.6.0): the hide-branch switch blanks the
                                labels display-only — resolution keeps running,
                                so flipping it back needs no re-query. */}
                            {settings.showTabBranch &&
                              (tabBranchDirs[tab.id] ?? []).map((entry) => {
                              const branch =
                                entry.dir != null ? branchLabels[entry.dir] : undefined
                              if (branch == null || branch === '') return null
                              return (
                                <span
                                  key={entry.panelId}
                                  className={
                                    entry.focused ? 'tab-branch is-focused' : 'tab-branch'
                                  }
                                >
                                  {branch}
                                </span>
                              )
                            })}
                          </>
                        )}
                        {/* Pinned tab (#102/#103, v2.3.0): the pin indicator
                            REPLACES the close X outright (the PO: "the X
                            shouldn't exist") — a NON-INTERACTIVE span, not a
                            disabled button, no click handler (unpin lives in
                            the context menu). One pin per tab: the old
                            leading glyph is gone, and on a colored tab the
                            indicator IS the color marker (tinted inline; the
                            square dot renders only on unpinned colored tabs
                            above). */}
                        {tab.pinned === true ? (
                          <span
                            className="tab-pin-slot"
                            aria-hidden="true"
                            title="Pinned — unpin from the context menu"
                            style={
                              tab.color != null ? { color: tab.color } : undefined
                            }
                          >
                            <IconPinned />
                          </span>
                        ) : (
                          <button
                            className="tab-close"
                            aria-label={`Close ${label}`}
                            title={
                              only
                                ? 'A workspace keeps at least one terminal'
                                : 'Close tab'
                            }
                            disabled={only}
                            onClick={(e) => {
                              e.stopPropagation()
                              requestCloseTab(ws.id, tab.id, tabMenuLabel(ws, tab.id, i))
                            }}
                          >
                            <IconX />
                          </button>
                        )}
                      </div>
                    )
                  })}
                  <button
                    className="tab-add icon-btn"
                    aria-label="New terminal tab"
                    title="New terminal tab"
                    onClick={() =>
                      persist(
                        addTab(stateRef.current, ws.id, undefined, undefined, {
                          // Starts in the tab-I-was-on's folder (quickupdate
                          // 2026-09-13); #27 gates every cwd path.
                          inheritCwd: settingsRef.current.sessionRestoreEnabled,
                        }),
                      )
                    }
                  >
                    <IconPlus />
                  </button>
                  {/* #78 (v1.6.0): the per-tab shell arrow — rendered ONLY
                      when the detector finds more than one shell (pure rule:
                      newTabArrowVisible), so a 0/1-shell machine keeps the
                      pre-#78 bar byte-identical. The dropdown feeds from the
                      SAME detected list as the Settings picker (plus the
                      saved custom command, no Auto row); a pick spawns
                      exactly one new LOCAL tab in that shell — spawn-time
                      only, nothing persists, the plain "+" and the new-tab
                      shortcut keep the Settings default, and SSH tabs are
                      untouched (a remote surface never receives a shell). */}
                  {newTabArrowVisible(detectedShells) && (
                    <div
                      className="tab-shell-create"
                      ref={shellMenuWsId === ws.id ? tabShellMenuRef : undefined}
                    >
                      <button
                        className="icon-btn tab-add-arrow"
                        data-testid="new-tab-shell-arrow"
                        aria-label="New terminal tab in a chosen shell"
                        title="New terminal tab in a chosen shell"
                        aria-haspopup="menu"
                        aria-expanded={shellMenuWsId === ws.id}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect()
                          setShellMenuPos({ top: r.bottom + 4, left: r.left })
                          setShellMenuWsId((cur) => (cur === ws.id ? null : ws.id))
                        }}
                      >
                        <IconChevronDown />
                      </button>
                      {ws.id === shellMenuRenderId && (
                        <div
                          className={`create-dropdown tab-shell-dropdown${shellMenuPop.closing ? ' is-closing' : ''}`}
                          role="menu"
                          data-testid="new-tab-shell-menu"
                          style={{ top: shellMenuPos.top, left: shellMenuPos.left }}
                        >
                          {tabShellOptions(detectedShells, settings.defaultShell).map(
                            (o) => (
                              <button
                                key={o.value ?? o.label}
                                className="menu-item"
                                role="menuitem"
                                onClick={() => {
                                  // tabShellOptions never emits a null value
                                  // (no Auto row) — the guard is for TS.
                                  if (o.value == null) return
                                  setShellMenuWsId(null)
                                  addTabInShell(ws.id, o.value)
                                }}
                              >
                                {o.label}
                              </button>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {/* Live insertion line for tab drags (round 3). */}
                  {drag?.kind === 'tab' && drag.wsId === ws.id && tabDrop != null && (
                    <div
                      className="drag-line-tab"
                      style={{ left: dropLineInList(tabDrop.lineLeft, drag.barLeft, drag.barScroll) }}
                    />
                  )}
                </div>
                {/* Every tab's panes stay mounted (hidden when not active) so
                    each keeps its shells — the same contract workspace
                    switching already follows. */}
                <div className="tab-panes-area">
                  {(ws.tabs ?? []).map((tab) => (
                    <div
                      key={tab.id}
                      data-testid={`tab-panes-${tab.id}`}
                      className={`tab-panes ${tab.id === activeTab?.id ? '' : 'is-hidden'}`}
                    >
                      <PanelSurfaces
                        workspaceId={ws.id}
                        workspaceName={ws.name}
                        tabId={tab.id}
                        layout={tab.layout}
                        activePanelId={
                          tab.id === activeTab?.id ? activePanelOf(state, ws.id) : null
                        }
                        focused={isActive}
                        firstLeafId={leafIds(tab.layout)[0] ?? ''}
                        zoomedPanelId={zoomedPanelOf(state, tab.id)}
                        onToggleZoom={(panelId) => toggleWorkspaceZoom(ws.id, panelId)}
                        // Session-restore toggle off (#27 HITL follow-up):
                        // strip the saved cwds so every shell starts in the
                        // default directory. sshTarget survives — a
                        // configured remote panel must not silently become
                        // local.
                        panels={
                          settings.sessionRestoreEnabled
                            ? ws.panels
                            : (ws.panels ?? []).map((p) =>
                                p.workingDirectory == null
                                  ? p
                                  : { ...p, workingDirectory: undefined },
                              )
                        }
                        onResize={(splitId, ratio, container) =>
                          resizeWorkspacePanel(ws.id, splitId, ratio, container)
                        }
                        onResizeEnd={commitResize}
                        onClose={(panelId) => requestClosePanel(ws.id, panelId)}
                        onFocusPanel={(panelId) => focusWorkspacePanel(ws.id, panelId)}
                        // #77 + #78: the shell for every newly spawned local
                        // panel of THIS tab — the tab's own persisted shell
                        // (the arrow dropdown's pick) wins, otherwise the
                        // Settings default (null = Auto → no prop).
                        shell={tab.shell ?? settings.defaultShell ?? undefined}
                        onPanelActivity={notePanelActivity}
                        onPanelCompletion={notePanelCompletion}
                        onPanelViewportResize={notePanelViewportResize}
                        onPanelUserInput={(panelId, submitted) => {
                          focusWorkspacePanel(ws.id, panelId)
                          notePanelUserInput(panelId, submitted)
                        }}
                        onPanelOpened={notePanelOpened}
                        statuses={statuses}
                        statusEnabled={settings.agentStatusEnabled}
                        restartToken={restartTokens[tab.id] ?? 0}
                        // Unread ring (#56; v2.1.0 PO round 5): viewed = the
                        // ACTIVE tab of the ACTIVE workspace while the window
                        // is focused — the whole on-screen split, not just the
                        // pane that owns the keyboard. The same set every
                        // badge and row reads.
                        isPanelUnread={(panelId) =>
                          unreadVisible(
                            unread,
                            panelId,
                            statuses[panelId],
                            viewedPanels.has(panelId),
                          )
                        }
                        // Sleep (v2.1.0 PO round 4, ref #162): the shell's
                        // suspended set is the synchronous source the
                        // surfaces' teardown reads at unmount time.
                        isPanelAsleep={(panelId) =>
                          suspendedPanelsRef.current.has(panelId)
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      </main>

      {/* The command palette (v2.2.0, #175): the Ctrl+Shift+P overlay.
          Execution goes through dispatchShortcut — the keyboard path's
          exact semantics — and the palette closes either way; an action
          with unmet preconditions stays the same silent no-op the keys
          produce. */}
      {commandPalettePop.mounted && (
        <CommandPaletteDialog
          closing={commandPalettePop.closing}
          bindings={effectiveBindings(settings.shortcuts)}
          onExecute={(id) => {
            dispatchShortcut(id)
            setCommandPaletteOpen(false)
          }}
          onClose={() => setCommandPaletteOpen(false)}
        />
      )}

      {settingsPop.mounted && (
        <SettingsDialog
          closing={settingsPop.closing}
          settings={settings}
          onChange={applySettings}
          onClose={closeSettings}
          initialView={settingsInitialView}
          onOpenSettingsFile={openSettingsFile}
          onImportWizard={() => {
            setWizardKind('cmux')
            setWizardOpen(true)
          }}
          onHerdrWizard={() => {
            setWizardKind('herdr')
            setWizardOpen(true)
          }}
          onTransferWizard={(direction) => {
            setWizardKind(direction === 'import' ? 'transfer-import' : 'transfer-export')
            setWizardOpen(true)
          }}
          onExportFile={runExportFile}
          exportStatus={exportStatus}
          onResetAll={() => {
            void resetAllAndRelaunch()
          }}
          updates={{
            state: updateState,
            onCheck: checkForUpdates,
            onInstall: installUpdate,
          }}
          appVersion={appVersion ?? undefined}
          shells={detectedShells}
          onStorestationToggle={handleStorestationToggle}
          onStorestationAutostartToggle={applyStorestationAutostart}
          storestationStatus={storestationStatus}
          onCoreToggle={applyCoreToggle}
          onSessionStart={(secs) => applySessionOp('core_session_start', secs)}
          onSessionExtend={(secs) => applySessionOp('core_session_extend', secs)}
          onSessionStop={() => applySessionOp('core_session_stop')}
          onSessionExpiry={refreshStorestationStatus}
          coreStatus={{
            // The mirror (daemon's truth). null mirror = a daemon that has
            // not reported (or is gone) — the switch reads OFF, the honest
            // default: nothing outside a live daemon can hold the block.
            enabled: coreMirror?.enabled ?? false,
            held: coreMirror?.held ?? false,
            instruction: coreMirror?.instruction ?? null,
            session: coreMirror?.session ?? null,
            error: coreError,
          }}
        />
      )}

      {/* Storestation stop confirmation (#86): stopping the daemon kills
          every session it owns — when any exist, the stop is CONFIRMED and
          names the count. Cancel does nothing. */}
      {stopConfirmRender != null && (
        <div
          className={`modal-overlay${stopConfirmPop.closing ? ' is-closing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label="Stop umux Storestation"
          data-testid="storestation-stop-dialog"
          onClick={() => setStorestationStopConfirm(null)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-card__header">
              <span className="modal-card__title">Stop umux Storestation?</span>
            </div>
            <div className="modal-card__message">
              {stopConfirmRender === 1
                ? '1 session is still running. Stopping the daemon closes it and every terminal in it.'
                : `${stopConfirmRender} sessions are still running. Stopping the daemon closes them and every terminal in them.`}
            </div>
            <div className="modal-card__actions">
              <button
                type="button"
                className="btn-secondary"
                data-testid="storestation-stop-cancel"
                onClick={() => setStorestationStopConfirm(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                data-testid="storestation-stop-confirm"
                onClick={() => {
                  setStorestationStopConfirm(null)
                  applyStorestation(false)
                }}
              >
                Stop daemon
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Update banner (issue #66): appears only when a check FOUND an update
          (updateResource != null) — quiet states never raise it. It follows
          the same state machine as the Settings row: the one-click install,
          its progress, and a failure readout with retry. */}
      {updateResource != null && !updateBannerDismissed && (
        <div className="update-banner" role="status" data-testid="update-banner">
          {updateState.kind === 'downloading' ? (
            <span>
              Downloading update —{' '}
              {downloadProgressText(updateState.received, updateState.total)}
            </span>
          ) : updateState.kind === 'error' ? (
            <>
              <span className="update-banner__error">{updateState.message}</span>
              <button type="button" className="btn-primary" onClick={installUpdate}>
                Retry
              </button>
            </>
          ) : (
            <>
              <span>
                umux {updateState.kind === 'available' ? updateState.version : ''} is
                available.
              </span>
              <button type="button" className="btn-primary" onClick={installUpdate}>
                Download &amp; restart
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss update banner"
            title="Dismiss"
            onClick={() => setUpdateBannerDismissed(true)}
          >
            <IconX />
          </button>
        </div>
      )}

      {/* The import/export wizard (#59; #80 rework 2026-11-22): scan →
          choose + live preview → apply, ONE dialog for cmux and both
          Terminal directions (each a descriptor; see the sources above).
          stateRef.current is captured at cmux-open time — the modal blocks
          the app behind it, so the preview cannot race the live tree. Apply
          persists AND closes Settings (applyWizardState), so both dialogs
          leave together. */}
      {wizardPop.mounted && wizardKind === 'cmux' && (
        <ImportWizard
          closing={wizardPop.closing}
          source={cmuxImportSource({
            liveState: stateRef.current,
            onReadSources: readWizardSources,
            onApply: applyWizardState,
            onClose: () => setWizardOpen(false),
          })}
        />
      )}
      {/* The herdr import wizard (v2.1.0, story #65): the SAME one-computation
          dialog, the herdr descriptor. The read is the read-only bridge
          (#158's read_herdr_import_sources — { session: string | null });
          Apply persists exactly the previewed state and closes Settings
          beside the wizard, the cmux mount's twin. */}
      {wizardPop.mounted && wizardKind === 'herdr' && (
        <ImportWizard
          closing={wizardPop.closing}
          source={herdrImportSource({
            liveState: stateRef.current,
            onReadSources: () =>
              invoke<{ session: string | null }>('read_herdr_import_sources'),
            onApply: applyWizardState,
            onClose: () => setWizardOpen(false),
          })}
        />
      )}
      {wizardPop.mounted &&
        (wizardKind === 'transfer-import' || wizardKind === 'transfer-export') && (
          <ImportWizard
            closing={wizardPop.closing}
            source={transferWizardSource(
              wizardKind === 'transfer-import' ? 'import' : 'export',
            )}
          />
        )}

      {pendingCloseShown != null && (
        <CloseConfirmDialog
          closing={pendingClosePop.closing}
          title={
            pendingCloseShown.kind === 'panel'
              ? 'Close this panel?'
              : pendingCloseShown.kind === 'tab'
                ? 'Close this tab?'
                : pendingCloseShown.kind === 'batch-tab-close'
                  ? `Close ${pendingCloseShown.tabIds.length} tabs?`
                  : `Close ${pendingCloseShown.workspaceIds.length} workspaces?`
          }
          message={
            pendingCloseShown.kind === 'panel'
              ? `Panel ${pendingCloseShown.label} has a running process. Closing it now will terminate that process.`
              : pendingCloseShown.kind === 'tab'
                ? `${pendingCloseShown.busyCount} panel${pendingCloseShown.busyCount === 1 ? '' : 's'} in tab ${pendingCloseShown.label} ha${pendingCloseShown.busyCount === 1 ? 's' : 've'} a running process. Closing it now will terminate ${pendingCloseShown.busyCount === 1 ? 'it' : 'them'}.`
                : pendingCloseShown.kind === 'batch-tab-close'
                  ? `${pendingCloseShown.busyCount} panel${pendingCloseShown.busyCount === 1 ? '' : 's'} in the selected tabs ha${pendingCloseShown.busyCount === 1 ? 's' : 've'} a running process. Closing them now will terminate ${pendingCloseShown.busyCount === 1 ? 'it' : 'them'}.${pendingCloseShown.skippedPinned != null && pendingCloseShown.skippedPinned > 0 ? ` ${pendingCloseShown.skippedPinned} pinned tab${pendingCloseShown.skippedPinned === 1 ? ' was' : 's were'} skipped — unpin to close.` : ''}`
                  : `${pendingCloseShown.busyCount} panel${pendingCloseShown.busyCount === 1 ? '' : 's'} in the selected workspaces ha${pendingCloseShown.busyCount === 1 ? 's' : 've'} a running process. Closing them now will terminate ${pendingCloseShown.busyCount === 1 ? 'it' : 'them'}.`
          }
          confirmLabel="Close anyway"
          onConfirm={confirmPendingClose}
          onCancel={() => setPendingClose(null)}
        />
      )}

      {pendingDeleteShown != null && (
        <CloseConfirmDialog
          closing={pendingDeletePop.closing}
          title="Delete this workspace?"
          message={`Delete "${pendingDeleteShown.name}" and close its panels? Its saved layout and settings for these panels are removed. This cannot be undone.`}
          confirmLabel="Delete"
          onConfirm={confirmPendingDelete}
          onCancel={() => setPendingDelete(null)}
        />
      )}

      {/* The one-time after-update card (#170). Shown only when the boot
          check decided "show" (see the effect above); dismissal records the
          version so the card never returns for it. */}
      {whatsNew != null && (
        <WhatsNewDialog
          version={whatsNew.version}
          notes={whatsNew.notes ?? []}
          onClose={closeWhatsNew}
        />
      )}

      {/* Shared destructive confirmation (#51): Delete group removes the
          group with EVERYTHING inside it. The message names how many
          workspaces are affected and warns when any has a live process —
          the same contract #53's batch actions will reuse. */}
      {pendingDeleteGroupShown != null && (
        <CloseConfirmDialog
          closing={pendingDeleteGroupPop.closing}
          title={`Delete group "${pendingDeleteGroupShown.name}"?`}
          message={`Delete "${pendingDeleteGroupShown.name}" with everything inside it? ${
            pendingDeleteGroupShown.workspaceCount
          } workspace${pendingDeleteGroupShown.workspaceCount === 1 ? '' : 's'} will be removed. This cannot be undone.${
            pendingDeleteGroupShown.busyCount > 0
              ? ` ${pendingDeleteGroupShown.busyCount} panel${
                  pendingDeleteGroupShown.busyCount === 1 ? ' has' : 's have'
                } a running process that will be terminated.`
              : ''
          }`}
          confirmLabel="Delete"
          onConfirm={confirmDeleteGroup}
          onCancel={() => setPendingDeleteGroup(null)}
        />
      )}

      {/* Batch delete confirmation (#53): ONE dialog for the whole
          selection — total affected workspaces (deduped subtrees) and the
          live-process warning, the same contract as the single/group delete. */}
      {pendingBatchDeleteShown != null && (
        <CloseConfirmDialog
          closing={pendingBatchDeletePop.closing}
          title={`Delete ${pendingBatchDeleteShown.workspaceCount} workspace${pendingBatchDeleteShown.workspaceCount === 1 ? '' : 's'}?`}
          message={`Delete the selection with everything inside it? ${
            pendingBatchDeleteShown.workspaceCount
          } workspace${pendingBatchDeleteShown.workspaceCount === 1 ? '' : 's'} will be removed. This cannot be undone.${
            pendingBatchDeleteShown.busyCount > 0
              ? ` ${pendingBatchDeleteShown.busyCount} panel${
                  pendingBatchDeleteShown.busyCount === 1 ? ' has' : 's have'
                } a running process that will be terminated.`
              : ''
          }`}
          confirmLabel="Delete"
          onConfirm={confirmBatchDelete}
          onCancel={() => setPendingBatchDelete(null)}
        />
      )}

      {menuRender != null && (
        <div
          className={`context-menu${menuPop.closing ? ' is-closing' : ''}`}
          ref={menuRef}
          // Position: the pointer's coordinates, PULLED BACK inside the
          // viewport once the menu's real size is known (menuPos; the raw
          // coordinates render for the single pre-paint pass only).
          style={{
            left: menuPos?.left ?? menuRender.x,
            top: menuPos?.top ?? menuRender.y,
          }}
          role="menu"
          // Any click inside the menu (item or padding) closes it — the
          // window-level close listener alone is not enough now that it is
          // time-guarded against the opening gesture.
          onClick={() => setMenu(null)}
        >
          {menuRender.switcherFor != null ? (
            /* View-switcher menu (#130, v2.0.0): one action — Rename. It
                drives the same inline edit the double-click starts. */
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => {
                const view = menuRender.switcherFor as SidebarView
                setMenu(null)
                startSwitcherRename(view)
              }}
            >
              <IconPencil />
              Rename
            </button>
          ) : menuRender.wsPickerFor != null ? (
            /* "Move to workspace ▸" picker (#106): swaps the menu's contents
                IN PLACE — one button per OTHER workspace; picking one lands
                the whole selected tab batch there (moveTabsToWorkspace keeps
                sessions and cwds). The source workspace is left out — moving
                there is a no-op. */
            <div className="menu-picker" onClick={(e) => e.stopPropagation()}>
              <div className="menu-picker-title">Move to workspace…</div>
              {state.workspaces
                .filter((w) => w.id !== menuRender.wsPickerFor)
                .map((w) => (
                  <button
                    key={w.id}
                    className="menu-item"
                    role="menuitem"
                    onClick={() => pickMoveTabsToWorkspace(w.id)}
                  >
                    {w.name}
                  </button>
                ))}
              {state.workspaces.length <= 1 && (
                <div className="menu-note">No other workspaces yet.</div>
              )}
            </div>
          ) : menuRender.groupPickerFor != null ? (
            /* "Move to group…" picker (#49): swaps the menu's contents IN
                PLACE — one button per top-level group (the workspace's
                current group is left out; moving there is a no-op), plus the
                fresh-name field that creates a group on the fly and files
                the workspace into it. Clicks inside stay local — only an
                item, Enter, or an outside click closes. */
            <div className="menu-picker" onClick={(e) => e.stopPropagation()}>
              <div className="menu-picker-title">Move to group…</div>
              {state.groups
                .filter(
                  (g) =>
                    g.id !==
                    state.workspaces.find((w) => w.id === menuRender.groupPickerFor)
                      ?.groupId,
                )
                .map((g) => (
                  <button
                    key={g.id}
                    className="menu-item"
                    role="menuitem"
                    onClick={() => pickExistingGroup(g.id)}
                  >
                    <IconFolder />
                    {g.name}
                  </button>
                ))}
              {state.groups.length === 0 && (
                <div className="menu-note">No groups yet — name one below.</div>
              )}
              <div className="menu-separator" />
              <input
                className="text-input menu-picker-input"
                aria-label="New group name"
                placeholder="new group name"
                autoFocus
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') pickNewGroup()
                  if (e.key === 'Escape') setMenu(null)
                }}
              />
              <button className="menu-item" role="menuitem" onClick={pickNewGroup}>
                <IconFolderPlus />
                Create group and move
              </button>
            </div>
          ) : menuRender.colorPickerFor != null ? (
            /* Color swatch picker (#69): the eight fixed palette swatches
                plus the clear entry, swapped IN PLACE like the group picker.
                Every row is an ordinary interactive menu-item — the shared
                class carries the press feedback (story #101 standing rule). */
            <div className="menu-picker" onClick={(e) => e.stopPropagation()}>
              <div className="menu-picker-title">Color</div>
              {(() => {
                // The picker's target (#69 workspace, #70 tab or group) —
                // the same lookup the pick handler branches on.
                let current: string | null = null
                if (menuRender.tabId != null) {
                  for (const w of state.workspaces) {
                    const tab = w.tabs?.find((t) => t.id === menuRender.colorPickerFor)
                    if (tab != null) {
                      current = tab.color ?? null
                      break
                    }
                  }
                } else if (state.groups.some((g) => g.id === menuRender.colorPickerFor)) {
                  current =
                    state.groups.find((g) => g.id === menuRender.colorPickerFor)?.color ??
                    null
                } else {
                  current =
                    state.workspaces.find((w) => w.id === menuRender.colorPickerFor)
                      ?.color ?? null
                }
                return (
                  <>
                    {COLOR_PALETTE.map((c) => (
                      <button
                        key={c.hex}
                        className="menu-item"
                        role="menuitem"
                        aria-label={`Set color ${c.name}`}
                        onClick={() => pickWorkspaceColor(c.hex)}
                      >
                        <span
                          className="menu-color-dot"
                          style={{ background: c.hex }}
                        />
                        {current === c.hex ? `${c.name} (picked — again to clear)` : c.name}
                      </button>
                    ))}
                    {/* Custom entry (issue 163 / story #140): an arbitrary
                        color beside the fixed eight — this SUPERSEDES
                        v1.5.0's palette-only rule per the PO (2026-09-12),
                        so do not "fix" it back to palette-only. The native
                        <input type="color"> emits exactly lowercase
                        #rrggbb; the pick lands through the SAME shared
                        handler as the palette rows, whose toggle clears
                        when the node already wears the exact color. The
                        input is uncontrolled and reset after every pick,
                        so re-picking the node's own color fires change
                        again (native inputs only fire when the value
                        moves). Clicking anywhere on the row opens the
                        picker — label-with-input, no showPicker() (that
                        API is not safe on the Linux webview). */}
                    <label
                      className="menu-item"
                      role="menuitem"
                      aria-label="Set a custom color"
                    >
                      <input
                        type="color"
                        className="menu-color-input"
                        defaultValue={CUSTOM_COLOR_SEED}
                        onChange={(e) => {
                          pickWorkspaceColor(e.currentTarget.value)
                          e.currentTarget.value = CUSTOM_COLOR_SEED
                        }}
                      />
                      {current != null &&
                      !COLOR_PALETTE.some((c) => c.hex === current)
                        ? 'Custom (picked — again to clear)'
                        : 'Custom…'}
                    </label>
                    <div className="menu-separator" />
                    <button
                      className="menu-item"
                      role="menuitem"
                      aria-label="Clear color"
                      onClick={() => pickWorkspaceColor(null)}
                    >
                      <span className="menu-color-dot menu-color-dot-none" />
                      Clear color
                    </button>
                  </>
                )
              })()}
            </div>
          ) : (
            <>
          {menuRender.tabId == null && (
            <>
              <button className="menu-item" role="menuitem" onClick={startCreate}>
                <IconPlus />
                New workspace
              </button>
              {/* New group (#48): the sidebar's group action, reachable from
                  every non-tab menu — same inline-field pattern. */}
              <button className="menu-item" role="menuitem" onClick={() => {
                setMenu(null)
                startCreateGroup()
              }}>
                <IconFolderPlus />
                New group
              </button>
            </>
          )}
          {/* Tab-scoped actions (#37 follow-up): the menu opened from a
              TERMINAL TAB offers the tab's own actions — rename, pin, close —
              plus the splits (they target the tab's active panel). NO Sleep
              entry (v2.1.0 PO round 5): Sleep lives only in the selection
              (batch) and workspace menus. The workspace-list actions below
              stay hidden here. */}
          {menuRender.tabId != null &&
            menuRender.workspaceId != null &&
            !showTabBatch &&
            (() => {
              const ws = state.workspaces.find((w) => w.id === menuRender.workspaceId)
              const index = ws?.tabs?.findIndex((t) => t.id === menuRender.tabId) ?? -1
              const tab = ws?.tabs?.[index]
              const pinned = tab?.pinned === true
              const only = (ws?.tabs ?? []).length <= 1
              // Separate (#121): meaningful only while the tab HOLDS a split.
              const separable = tab != null && leafIds(tab.layout).length > 1
              return (
                <>
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={renameTabFromMenu}
                  >
                    <IconPencil />
                    Rename tab
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={togglePinTabFromMenu}
                  >
                    <IconPinned />
                    {pinned ? 'Unpin tab' : 'Pin tab'}
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    // stopPropagation: this item SWAPS the menu's contents for
                    // the color picker (#70) instead of closing it.
                    onClick={(e) => {
                      e.stopPropagation()
                      openColorPicker()
                    }}
                  >
                    <IconContrast />
                    Color
                  </button>
                  <div className="menu-separator" />
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={() => splitFromMenu('horizontal')}
                  >
                    <IconLayoutColumns />
                    Split horizontal
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={() => splitFromMenu('vertical')}
                  >
                    <IconLayoutRows />
                    Split vertical
                  </button>
                  {/* Separate (#121): the tab's split terminals become
                      separate tabs — each with its own folder line + status
                      chip in the sidebar. PO round 4: the entry shows ONLY
                      while the tab HOLDS a split (more than one panel); a
                      single-panel tab has nothing to separate, so the menu
                      item is absent — not disabled. */}
                  {separable && (
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={separateFromMenu}
                    >
                      <IconArrowsSplit2 />
                      Separate
                    </button>
                  )}
                  <button
                    className="menu-item"
                    role="menuitem"
                    // Tab fullscreen (2026-09-08): the tab's terminal takes the
                    // whole shell (sidebar + tab bars hidden); ESC brings the
                    // chrome back.
                    onClick={enterTabFullscreen}
                  >
                    <IconArrowsDiagonal />
                    Full screen
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    // Restart terminal (#144): every pane of the tab closes its
                    // shell and boots a brand-new one. Deliberate, so no
                    // confirmation — the click itself is the decision, the same
                    // spirit as the TUI's restart.
                    title="Closes and starts every terminal in this tab fresh"
                    onClick={restartTabFromMenu}
                  >
                    <IconRefresh />
                    Restart terminal
                  </button>
                  <button
                    className="menu-item danger"
                    role="menuitem"
                    // Unclosable while pinned (#103, v2.3.0): pinned wins over
                    // the last-tab rule — it is the stricter guard, and the
                    // hint names the way out (unpin first).
                    disabled={pinned || only}
                    title={
                      pinned
                        ? 'Unpin the tab to close it'
                        : only
                          ? 'A workspace keeps at least one terminal'
                          : undefined
                    }
                    onClick={closeTabFromMenu}
                  >
                    <IconX />
                    Close tab
                  </button>
                </>
              )
            })()}
          {/* Batch TAB menu (#106): opened from a tab that belongs to a
              multi-selection. The single-node actions above hide (the
              !showTabBatch guard) — these act on the WHOLE selection: Sleep
              selected (v2.1.0 PO round 2: the Sleep action joined the tab
              batch, Sleep ↔ Wake by the selection's state), Close selected
              resolves through the shared confirmation, Move to workspace
              swaps the menu for the workspace picker IN PLACE. Rename stays
              single-node by design (the #53 rule). */}
          {showTabBatch && menuRender.workspaceId != null &&
            (() => {
              // Unclosable batch (#103, v2.3.0): an ALL-PINNED selection has
              // nothing the batch may close or sleep — both entries render
              // disabled with the same hint the single-tab menu carries.
              const batchWs = state.workspaces.find((w) => w.id === menuRender.workspaceId)
              const batchAllPinned = (menuTabBatchIds ?? []).every(
                (tid) => batchWs?.tabs?.find((t) => t.id === tid)?.pinned === true,
              )
              const batchHint = batchAllPinned
                ? 'Unpin the tabs to close them'
                : undefined
              return (
                <>
                  <button
                    className="menu-item"
                    role="menuitem"
                    // Sleep (v2.1.0 PO round 4, ref #162): Sleep IS Close — the
                    // selected tabs leave the bar like Close selected, their
                    // PTYs only stay suspended underneath. No flip, no Wake.
                    disabled={batchAllPinned}
                    title={
                      batchAllPinned
                        ? batchHint
                        : 'Suspends every terminal of the selected tabs and closes them like Close'
                    }
                    onClick={() => {
                      const wsId = menu?.workspaceId
                      if (wsId == null) return
                      sleepTabsFromMenu(wsId, menuTabBatchIds ?? [])
                    }}
                  >
                    <IconMoonStars />
                    Sleep selected
                  </button>
                  <button
                    className="menu-item danger"
                    role="menuitem"
                    disabled={batchAllPinned}
                    title={batchHint}
                    onClick={closeSelectedTabsFromMenu}
                  >
                    <IconX />
                    Close selected
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={(e) => {
                      e.stopPropagation()
                      openWorkspacePickerFromMenu()
                    }}
                  >
                    <IconFolder />
                    Move to workspace
                  </button>
                </>
              )
            })()}
          {/* Batch selection menu (#53): opened from a row that belongs to a
              multi-selection. One set of actions for EVERY selected node —
              Move to group…, Pin all/Unpin all, Sleep all (v2.1.0 PO round 4,
              ref #162: Sleep IS Close — the same closeWorkspaces the old
              Close all ran, the PTYs only stay suspended underneath),
              Delete all (the destructive one resolves to the shared
              confirmation). Rename is hidden here by design: it is a
              single-node action only. */}
          {menuBatchIds != null &&
            (() => {
              const anyUnpinned = menuBatchIds.some(
                (id) => !isNodePinned(state, id),
              )
              return (
                <>
                  <div className="menu-separator" />
                  <button
                    className="menu-item"
                    role="menuitem"
                    // Swaps the menu for the group picker IN PLACE, with the
                    // batch flag set — the pick applies to the whole
                    // selection.
                    onClick={(e) => {
                      e.stopPropagation()
                      openGroupPicker()
                    }}
                  >
                    <IconFolder />
                    Move to group…
                  </button>
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={() => batchPinFromMenu(anyUnpinned)}
                  >
                    <IconPinned />
                    {anyUnpinned ? 'Pin all' : 'Unpin all'}
                  </button>
                  <div className="menu-separator" />
                  <button
                    className="menu-item"
                    role="menuitem"
                    // Sleep (v2.1.0 PO round 4, ref #162): Sleep IS Close —
                    // the selected workspaces close like the old Close all,
                    // their PTYs only stay suspended underneath. No flip.
                    title="Suspends every terminal of the selected workspaces and closes them like Close"
                    onClick={() => sleepBatchFromMenu(menuBatchIds)}
                  >
                    <IconMoonStars />
                    Sleep all
                  </button>
                  <button
                    className="menu-item danger"
                    role="menuitem"
                    onClick={batchDeleteFromMenu}
                  >
                    <IconX />
                    Delete all
                  </button>
                </>
              )
            })()}
          {menuRender.tabId == null && menuRender.workspaceId && menuBatchIds == null && (() => {
            // #47 (plan Phase 1): the splits LEFT the workspace menu — they
            // stay on the tab menu and the shortcuts, where the panel they
            // split is unambiguous. Pin / Rename / Delete remain (Adam's
            // position: Pin directly before Delete), joined by "Move to
            // group…" (#49).
            const menuTarget = state.workspaces.find(
              (w) => w.id === menuRender.workspaceId,
            )
            const pinned = menuTarget?.pinned === true
            // Local for the Sleep handler (the guard already narrowed the
            // id; the closure needs a plain value).
            const menuWsId = menuRender.workspaceId ?? ''
            return (
              <>
                <div className="menu-separator" />
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={togglePinFromMenu}
                >
                  <IconPinned />
                  {pinned ? 'Unpin workspace' : 'Pin workspace'}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={renameFromMenu}
                >
                  <IconPencil />
                  Rename workspace
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  // stopPropagation: this item SWAPS the menu's contents for
                  // the color picker (#69) instead of closing it — the
                  // container's close-on-click must not fire over it.
                  onClick={(e) => {
                    e.stopPropagation()
                    openColorPicker()
                  }}
                >
                  <IconContrast />
                  Color
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  // stopPropagation: this item SWAPS the menu's contents for
                  // the picker instead of closing it — the container's
                  // close-on-click must not fire over it.
                  onClick={(e) => {
                    e.stopPropagation()
                    openGroupPicker()
                  }}
                >
                  <IconFolder />
                  Move to group…
                </button>
                <div className="menu-separator" />
                <button
                  className="menu-item"
                  role="menuitem"
                  // Sleep (v2.1.0 PO round 4, ref #162): Sleep IS Close —
                  // the workspace closes like closeWorkspace (panels leave
                  // the view, activation hands to a sibling, the row closes
                  // like any closed workspace's), its PTYs only stay
                  // suspended underneath. No flip, no Wake.
                  title="Suspends every terminal of this workspace and closes it like Close"
                  onClick={() => sleepWorkspaceFromMenu(menuWsId)}
                >
                  <IconMoonStars />
                  Sleep workspace
                </button>
                <div className="menu-separator" />
                <button
                  className="menu-item danger"
                  role="menuitem"
                  onClick={deleteFromMenu}
                >
                  <IconX />
                  Delete workspace
                </button>
              </>
            )
          })()}
          {/* Group row menu (#48; complete since #51/#52): Pin/Unpin, Rename,
              Unpack (dissolve — children return to top level) and the
              destructive Delete, which asks through the shared confirmation
              whenever the group holds anything. */}
          {menuRender.tabId == null && menuRender.groupId && menuBatchIds == null && (() => {
            const menuGroup = state.groups.find((g) => g.id === menuRender.groupId)
            if (menuGroup == null) return null
            const pinned = menuGroup.pinned === true
            return (
              <>
                <div className="menu-separator" />
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={togglePinGroupFromMenu}
                >
                  <IconPinned />
                  {pinned ? 'Unpin group' : 'Pin group'}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={renameGroupFromMenu}
                >
                  <IconPencil />
                  Rename group
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  // stopPropagation: this item SWAPS the menu's contents for
                  // the color picker (#70) instead of closing it.
                  onClick={(e) => {
                    e.stopPropagation()
                    openColorPicker()
                  }}
                >
                  <IconContrast />
                  Color
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={unpackGroupFromMenu}
                >
                  <IconFolder />
                  Unpack group
                </button>
                <div className="menu-separator" />
                <button
                  className="menu-item danger"
                  role="menuitem"
                  onClick={deleteGroupFromMenu}
                >
                  <IconX />
                  Delete group
                </button>
              </>
            )
          })()}
          {menuRender.header && (
            <>
              <div className="menu-separator" />
              <button className="menu-item" role="menuitem" onClick={minimize}>
                <IconMinus />
                Minimize
              </button>
              <button className="menu-item" role="menuitem" onClick={toggleMaximize}>
                <IconSquare />
                Maximize
              </button>
              <button className="menu-item danger" role="menuitem" onClick={close}>
                <IconX />
                Close
              </button>
            </>
          )}
            </>
          )}
        </div>
      )}
      {/* Listening-ports tooltip (#42): appears under the hovered row once
          its ONE pull answers; the explicit text makes "nothing listens"
          unambiguous. Round 2: the tooltip is enterable (entering it
          cancels the grace-close). Since #72 each port button OPENS its
          localhost URL in the browser and still copies it. */}
      {portsTipRender != null && portsTipRender.ports !== null && (
        <div
          className={`tab-ports-tip${portsTipPop.closing ? ' is-closing' : ''}`}
          role="tooltip"
          style={{ left: portsTipRender.left, top: portsTipRender.top }}
          onMouseEnter={holdPortsTip}
          onMouseLeave={closePortsTip}
        >
          {portsTipRender.ports.length === 0 ? (
            formatPorts(portsTipRender.ports)
          ) : (
            portsTipRender.ports.map((port, i) => (
              <Fragment key={port}>
                {i > 0 && ' · '}
                <button
                  className="tab-ports-tip-port"
                  title={`Open http://localhost:${port}`}
                  onClick={() => openPort(port)}
                >
                  {port}
                </button>
              </Fragment>
            ))
          )}
        </div>
      )}
      {/* The drag ghost (round 4): a pill carrying the dragged row's name
          travels just under the pointer — the carrier is never invisible.
          React seeds the transform once at activation; the window pointermove
          mutates it imperatively from there. */}
      {drag != null && (
        <div
          className="drag-ghost"
          ref={ghostRef}
          style={{ transform: `translate(${drag.x + 12}px, ${drag.y + 10}px)` }}
        >
          {drag.kind === 'sidebar' && drag.isGroup && (
            <IconFolder className="drag-ghost-icon" />
          )}
          <span>{drag.label}</span>
        </div>
      )}
    </div>
  )
}
