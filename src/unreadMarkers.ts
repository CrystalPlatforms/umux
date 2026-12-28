// unreadMarkers — per-panel unread state above the agent-status machine
// (v2.0.0 / #56, plan issue F1).
//
// Pure module: a small reducer over the OSC-derived agent stream's SIGNALS.
// It layers on top of AgentStatusMachine (which stays untouched — markers are
// a layer above it) and adds the one thing the machine does not know: whether
// the panel is CURRENTLY VIEWED.
//
// The rule (plan decision 2, extended v2.1.0 PO round 5): unread = a panel
// entering `needs-attention` while NOT currently viewed. "Viewed" = the user
// focused/activated the panel or typed into it, OR the panel sits in the
// ACTIVE tab of the ACTIVE workspace WHILE the OS window is focused — the
// whole on-screen split counts, so a glow only ever lights on panels the
// user is not looking at. The module stays pure: the window-focus gate lives
// in the host's `viewed` answer (false for everything while the window is in
// the background), so a marker still only ever moves through these
// functions.
//
// A marker is runtime state — nothing persists, a restart starts clean. The
// same unread set feeds #57 (jump-to-unread), the Agents View underline and
// the Livebar row underline.
//
// One deliberate steadiness rule (mirrors WaitingPingGate's philosophy): a
// marker is cleared by VIEWING (focus / activate / typing), not by the agent
// resuming output. A quietly waiting CLI's TUI repaints flip working↔needs
// -attention every few seconds; clearing on the down-flip would blink the
// ring on and off. The RENDERED visibility is still the PRD conjunction —
// `unreadVisible` requires the machine to currently BE needs-attention — so a
// machine reset to idle (the CLI exited) hides the marker until a new wait
// re-shows it, while the mark itself survives until the user actually looks.

import type { AgentStatus } from './agentStatus'

export type UnreadMarkers = {
  /// panelId -> when (ms, the host's clock) the marker was set. Presence in
  /// this record = the panel was signaled unread and the user has not viewed
  /// it since.
  marked: Record<string, number>
  /// panelId -> when (ms, the host's clock) the panel last signaled a STATUS
  /// TRANSITION or a PRESENCE flip — decision 4's ordering key. Never updated
  /// per output chunk: the host only calls on transitions (applySignal already
  /// diffs before/after) and on real presence flips (onPresence's boolean).
  lastSignalAt: Record<string, number>
}

export function initialUnreadMarkers(): UnreadMarkers {
  return { marked: {}, lastSignalAt: {} }
}

function withLastSignalAt(
  state: UnreadMarkers,
  panelId: string,
  now: number,
): UnreadMarkers {
  if (state.lastSignalAt[panelId] === now) return state
  return { ...state, lastSignalAt: { ...state.lastSignalAt, [panelId]: now } }
}

/// A status TRANSITION landed (`toStatus` differs from the previous status —
/// the host diffs, per chunk calls never reach here). Records decision 4's
/// `lastSignalAt` on EVERY transition, and marks the panel unread when it
/// entered needs-attention while NOT viewed. Entering needs-attention on a
/// VIEWED panel never marks. Re-signaling an already-marked panel keeps the
/// ONE marker (idempotent — the original `since` stands).
export function noteStatusTransition(
  state: UnreadMarkers,
  panelId: string,
  toStatus: AgentStatus,
  viewed: boolean,
  now: number,
): UnreadMarkers {
  let next = withLastSignalAt(state, panelId, now)
  if (toStatus !== 'needs-attention' || viewed) return next
  if (next.marked[panelId] != null) return next
  next = { ...next, marked: { ...next.marked, [panelId]: now } }
  return next
}

/// A PRESENCE flip (a known AI CLI appeared in / left the panel's foreground —
/// the poll repeats the same answer every ~2s and those repeats never reach
/// here). Updates the ordering key only; presence never marks or clears.
export function notePresenceFlip(
  state: UnreadMarkers,
  panelId: string,
  now: number,
): UnreadMarkers {
  return withLastSignalAt(state, panelId, now)
}

/// The user VIEWED the panel: focused/activated it, typed into it, the panel
/// became the rendered active one, or its whole tab did (v2.1.0: the viewed
/// tab clears as one — every on-screen pane is seen). Clears the marker —
/// nothing else. Safe to call redundantly (the common case: the viewed panel
/// is usually already clear).
export function notePanelViewed(
  state: UnreadMarkers,
  panelId: string,
): UnreadMarkers {
  if (state.marked[panelId] == null) return state
  const { [panelId]: _gone, ...rest } = state.marked
  return { ...state, marked: rest }
}

/// The panel closed (PTY lifetime): drop both records so the maps only ever
/// describe live panels.
export function forgetPanel(
  state: UnreadMarkers,
  panelId: string,
): UnreadMarkers {
  let next = state
  if (next.marked[panelId] != null) {
    const { [panelId]: _gone, ...rest } = next.marked
    next = { ...next, marked: rest }
  }
  if (next.lastSignalAt[panelId] != null) {
    const { [panelId]: _gone, ...rest } = next.lastSignalAt
    next = { ...next, lastSignalAt: rest }
  }
  return next
}

/// Does the panel carry a mark? (The raw record — jump targeting uses this.)
export function isMarked(state: UnreadMarkers, panelId: string): boolean {
  return state.marked[panelId] != null
}

/// The RENDERED unread state (the PRD conjunction): a mark AND the machine
/// currently in needs-attention AND the panel not currently viewed. A mark on
/// a panel whose machine fell back to idle (the agent exited, the CLI's own
/// idle escape) renders nothing; viewing clears the mark outright. `status`
/// absent (no machine yet) reads as idle.
export function unreadVisible(
  state: UnreadMarkers,
  panelId: string,
  status: AgentStatus | undefined,
  viewed: boolean,
): boolean {
  if (!viewed && status === 'needs-attention' && state.marked[panelId] != null) {
    return true
  }
  return false
}

/// The marked panel ids (insertion order not meaningful — sort by signal for
/// display).
export function markedPanelIds(state: UnreadMarkers): string[] {
  return Object.keys(state.marked)
}

/// The marked panel with the NEWEST signal — #57's jump target. Null when
/// nothing is marked. Ties break on the later-recorded mark (the same instant
/// is a degenerate case; the Object key order then decides deterministically).
export function mostRecentUnread(state: UnreadMarkers): string | null {
  let best: string | null = null
  let bestAt = -Infinity
  for (const panelId of Object.keys(state.marked)) {
    const at = state.lastSignalAt[panelId] ?? state.marked[panelId]
    if (at >= bestAt) {
      bestAt = at
      best = panelId
    }
  }
  return best
}
