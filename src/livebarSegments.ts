// livebarSegments — the Livebar's pure row renderer (v2.0.0 / #181–#183,
// plan issue F6, decision 8).
//
// ONE config (settings.livebar.segments — the ordered list from the 9-segment
// pool) drives ALL THREE surfaces: the livebar panel's rows (this renderer,
// called by the livebar page), the tray menu labels (the Rust side renders
// THESE cells' texts) and the Settings configurator's live preview (issue
// 154). The renderer is pure: a row of data + the segment config in → the
// cells out. Unknown segment names produce nothing; a blank cell (no folder,
// no git repo, no agent type) produces an EMPTY text — the panel skips blank
// cells when drawing and the menu label skips them when joining, which is
// exactly the "hidden without git" rule.
//
// `now`/`detectedAt` are EPOCH ms (Date.now): the livebar is a separate
// webview with its own performance clock, and only the wall clock is shared
// between the windows. The page re-ticks `time-running` locally every second
// without a round-trip.

import type { AgentStatus } from './agentStatus'
import { formatFolderTail } from './tabFolders'

/// One agent row's raw data — everything the segment pool can render. The
/// main window's shell assembles this from the Agents View model (issue 128)
/// plus its git-branch cache, and pushes it to the livebar page.
export type LivebarRowData = {
  panelId: string
  status: AgentStatus
  /// The presence name from the closed CLI list ("claude", …); null when the
  /// row is OSC-evidence only.
  agentType: string | null
  workspace: string
  tab: string
  folder: string | null
  /// The git branch label (the tabBranch seam, async + cached); null when
  /// the panel has no repository — the segment then renders blank/hidden.
  branch: string | null
  /// The linked-worktree name. The `git_branches` wire currently carries
  /// only branch labels (resolve_branch follows the worktree `.git` redirect
  /// but reports the BRANCH), so this renders blank until the wire grows the
  /// worktree name — the segment stays in the pool (plan risk note: the
  /// configurator absorbs either reading of the record).
  worktree: string | null
  /// The rendered unread state (mark + needs-attention + not viewed).
  unread: boolean
  /// When the row appeared, in EPOCH ms (Date.now) — `time-running`'s
  /// origin. Epoch, not performance-origin: the livebar is a SEPARATE
  /// webview with its own performance clock, and only the wall clock is
  /// shared between the two windows.
  detectedAt: number
  /// The render moment (epoch ms, same clock as detectedAt). The page
  /// renders with its own Date.now(), so a heartbeat push carries a fresh
  /// stamp without changing any row's meaning.
  now: number
}

/// One rendered segment cell — the same shape the Rust `LivebarCell` carries
/// for the menu mirror ({ segment, text }).
export type LivebarCell = {
  segment: string
  text: string
}

/// The panel-row wire shape for the menu push — the Rust `LivebarRow`.
/// `status` rides so the macOS popover can render the state dot + status
/// coloring; the plain tray menu (text-only by platform limits) ignores it.
export type LivebarMenuRow = {
  id: string
  status: AgentStatus
  unread: boolean
  cells: LivebarCell[]
}

const STATUS_TEXT: Record<AgentStatus, string> = {
  idle: 'idle',
  working: 'working',
  'needs-attention': 'needs input',
}

/// Seconds → a compact ticking timer ("45s", "12m 05s", "1h 02m 03s").
/// Negative/garbage clamps to 0s — a clock skew must never render a negative
/// timer.
export function formatLivebarUptime(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${two(m)}m ${two(s)}s`
  if (m > 0) return `${m}m ${two(s)}s`
  return `${s}s`
}

/// Render one row through the configured segments, IN CONFIG ORDER. The
/// segment texts:
///   agent-status → the machine state ("idle" / "working" / "needs input")
///   workspace    → the workspace's name
///   folder       → the folder TAIL (parent/target — the same display form
///                  the sidebar folder lines use), blank without a folder
///   tab          → the tab's display name
///   agent-type   → the CLI's name ("claude", …), blank without presence
///   git-branch   → the cached branch label, blank without a repository
///   worktree     → the linked-worktree name (blank until the wire grows it)
///   time-running → the live timer since the agent's detection
///   unread       → no text of its own: the flag rides `LivebarMenuRow
///                  .unread` — the panel underlines the whole row, the native
///                  menu prefixes "●" (no inline markup there)
export function renderLivebarCells(
  row: LivebarRowData,
  segments: readonly string[],
): LivebarCell[] {
  const cells: LivebarCell[] = []
  for (const segment of segments) {
    switch (segment) {
      case 'agent-status':
        cells.push({ segment, text: STATUS_TEXT[row.status] })
        break
      case 'workspace':
        cells.push({ segment, text: row.workspace })
        break
      case 'folder':
        cells.push({
          segment,
          text: row.folder == null ? '' : (formatFolderTail(row.folder) ?? ''),
        })
        break
      case 'tab':
        cells.push({ segment, text: row.tab })
        break
      case 'agent-type':
        cells.push({ segment, text: row.agentType ?? '' })
        break
      case 'git-branch':
        cells.push({ segment, text: row.branch ?? '' })
        break
      case 'worktree':
        cells.push({ segment, text: row.worktree ?? '' })
        break
      case 'time-running':
        cells.push({
          segment,
          text: formatLivebarUptime(row.now - row.detectedAt),
        })
        break
      case 'unread':
        // The marker segment: no text cell — the row's `unread` flag is the
        // render contract (underline on the panel, "● " prefix in the menu).
        cells.push({ segment, text: '' })
        break
      default:
        // Unknown names never render (the pool is a closed list; a stale
        // config entry just drops).
        break
    }
  }
  return cells
}
