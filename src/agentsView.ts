// agentsView — the Agents View's data model (v2.0.0 / #128, plan issue F3).
//
// Pure module: consumes the F1 plumbing (statuses, the presence map,
// `lastSignalAt`, the unread markers), the workspace model (panels → tab →
// workspace → group paths), the panel folders and returns the ORDERED row
// list. Both sidebar renderings (F5: the docked section and the separate
// view) and the Livebar (F6) render from THIS one model — single source.
//
// Membership (plan decision 3, the pure rule): a panel holds a row while
//   (a) the presence poll reports a known AI CLI in its foreground, OR
//   (b) its status machine is out of `idle` on OSC evidence;
// the row drops when presence is gone AND the status is back to idle, or the
// panel/tab/workspace closed (PTY lifetime). No process polling beyond the
// allowed closed-list presence check; NO terminal-content reads anywhere.
//
// Ordering (decision 4): rows sort newest-signal-first — `lastSignalAt`
// (every status transition or presence flip, recorded by the unread layer)
// desc; a panel never transitioned sorts by when its row appeared
// (`detectedAt`).
//
// Local panels only (the PRD defers SSH hosts to v2.5.0): a panel with an
// `sshTarget` never holds a row — its foreground is always the remote's ssh
// client and the view promises local agents.

import { leafIds } from './PaneLayout'
import type { AgentStatus } from './agentStatus'
import { unreadVisible, type UnreadMarkers } from './unreadMarkers'
import type { WorkspaceState } from './workspaces'

/// One row: everything both renderings and the Livebar need. `agentType` is
/// the presence name from the closed CLI list (null = OSC-evidence only —
/// e.g. a completion signal from an unlisted program's session). `unread` is
/// the RENDERED underline state (mark + needs-attention + not viewed), the
/// same conjunction the pane ring and tab badge use.
export type AgentViewRow = {
  panelId: string
  agentType: string | null
  workspaceId: string
  workspace: string
  tabId: string
  tab: string
  folder: string | null
  status: AgentStatus
  unread: boolean
  /// When the row APPEARED (the host's clock) — `time-running`'s origin for
  /// the Livebar and the ordering fallback for a never-transitioned panel.
  detectedAt: number
}

/// The module's runtime state: the current ordered rows plus the detection
/// clock. The host holds it in React state and feeds it back as `prev` —
/// reconcile is otherwise pure (in → out, injected clock).
export type AgentsViewRuntime = {
  rows: AgentViewRow[]
  detectedAt: Record<string, number>
}

export const emptyAgentsView: AgentsViewRuntime = { rows: [], detectedAt: {} }

export type AgentsViewInputs = {
  state: WorkspaceState
  /// Live per-panel machine statuses (absent panel = idle).
  statuses: Readonly<Record<string, AgentStatus>>
  /// panelId -> the known AI CLI's name (from the closed list). Absent = no
  /// CLI in the foreground.
  presence: Readonly<Record<string, string>>
  /// decision 4's ordering key (the unread layer records it).
  lastSignalAt: Readonly<Record<string, number>>
  /// The unread markers (row underline reads through unreadVisible).
  unread: UnreadMarkers
  /// The currently viewed panel (the focused pane of the active tab of the
  /// active workspace) — highlights the row the user is on (is-active).
  viewedPanelId: string | null
  /// ALL panels currently on screen (v2.1.0 PO round 5): every leaf of the
  /// ACTIVE tab of the ACTIVE workspace, WHILE the OS window is focused — a
  /// split's side-by-side panes are as seen as the keyboard owner. Empty when
  /// the window is in the background (nothing counts as viewed). A panel in
  /// this set never shows the unread underline.
  viewedPanels: ReadonlySet<string>
  /// #27: with session restore off, saved cwds must not pose as folders.
  sessionRestoreEnabled: boolean
}

/// One agent row per alive LOCAL panel of every OPEN workspace, sorted
/// newest-signal-first. Freshly alive panels get `detectedAt = now`; dead
/// ones drop out of the detection clock (a recreated panel restarts its
/// timer, exactly like a fresh session should).
export function reconcileAgentsView(
  prev: AgentsViewRuntime,
  inputs: AgentsViewInputs,
  now: number,
): AgentsViewRuntime {
  const { state, statuses, presence, lastSignalAt, unread, viewedPanels } = inputs
  // Which panel lives where, for the OPEN workspaces only — a closed
  // workspace's panels are gone (their shells torn down), so no rows.
  const detectedAt: Record<string, number> = {}
  const rows: AgentViewRow[] = []
  for (const ws of state.workspaces) {
    if (!state.openIds.includes(ws.id)) continue
    for (const tab of ws.tabs ?? []) {
      for (const panelId of leafIds(tab.layout)) {
        // SSH panels stay out of the view (v2.5.0's hosts, not today's).
        const meta = ws.panels?.find((p) => p.id === panelId)
        if (meta?.sshTarget != null) continue
        const status: AgentStatus = statuses[panelId] ?? 'idle'
        const agentType = presence[panelId] ?? null
        // Membership: presence OR non-idle OSC status (decision 3). A
        // quietly waiting CLI (presence on, machine idle) is still listed.
        if (agentType == null && status === 'idle') continue
        const since = prev.detectedAt[panelId] ?? now
        detectedAt[panelId] = since
        const folder =
          inputs.sessionRestoreEnabled && meta != null
            ? (meta.workingDirectory ?? null)
            : null
        rows.push({
          panelId,
          agentType,
          workspaceId: ws.id,
          workspace: ws.name,
          tabId: tab.id,
          tab: tab.name ?? `Tab ${(ws.tabs ?? []).indexOf(tab) + 1}`,
          folder,
          status,
          unread: unreadVisible(unread, panelId, status, viewedPanels.has(panelId)),
          detectedAt: since,
        })
      }
    }
  }
  // Newest signal first; a panel that never transitioned sorts by when its
  // row appeared. Stable for equal keys (Array#sort is stable — equal-signal
  // rows keep tree order).
  rows.sort((a, b) => {
    const ka = lastSignalAt[a.panelId] ?? a.detectedAt
    const kb = lastSignalAt[b.panelId] ?? b.detectedAt
    return kb - ka
  })
  return { rows, detectedAt }
}
