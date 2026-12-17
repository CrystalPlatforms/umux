// livebarConfig — the Settings configurator's pure reorder model (v2.0.0 /
// #177–#184, plan issue F7).
//
// The 9-segment pool (settings.LIVEBAR_SEGMENTS) produced as an ordered
// `livebar.segments` list: move / add / remove, each REFUSING what it cannot
// honestly do — a duplicate or unknown add, and a removal that would empty
// the row (the header-less row needs at least one segment, F7's AC). The
// Rust side enforces the same contracts on `umux settings set
// livebar-segments`; this module is the UI's twin so the configurator and
// the CLI can never diverge.

import { LIVEBAR_SEGMENTS } from './settings'

/// Human display names for the pool — the configurator's rows and chips
/// (and the preview's cells) show these, never the raw kebab-case keys.
export const LIVEBAR_SEGMENT_LABELS: Readonly<Record<string, string>> = {
  'agent-status': 'Agent status',
  workspace: 'Workspace',
  folder: 'Folder',
  tab: 'Tab',
  'agent-type': 'Agent type',
  'git-branch': 'Git branch',
  worktree: 'Worktree',
  'time-running': 'Time running',
  unread: 'Unread',
}

/// The display name for a segment key; an unknown key falls back to the key
/// itself (a stale config entry stays visible instead of vanishing).
export function livebarSegmentLabel(segment: string): string {
  return LIVEBAR_SEGMENT_LABELS[segment] ?? segment
}

/// Move the segment at `fromIndex` to `toIndex` (the drag&drop commit). Both
/// indexes must be in bounds and differ; anything else refuses (null) and
/// the caller keeps the current list.
export function moveLivebarSegment(
  list: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] | null {
  if (fromIndex < 0 || fromIndex >= list.length) return null
  if (toIndex < 0 || toIndex >= list.length) return null
  if (fromIndex === toIndex) return null
  const next = [...list]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

/// Append a pool segment to the row. Unknown names and duplicates refuse
/// (null) — the pool is a closed list and the row carries no repeats.
export function addLivebarSegment(
  list: readonly string[],
  segment: string,
): string[] | null {
  if (!LIVEBAR_SEGMENTS.includes(segment)) return null
  if (list.includes(segment)) return null
  return [...list, segment]
}

/// Remove a segment from the row. Unknown names refuse; removing the LAST
/// segment refuses — the minimum-one rule (an empty selection is refused,
/// F7's AC; the Rust CLI's settings_set refuses it with the same contract).
export function removeLivebarSegment(
  list: readonly string[],
  segment: string,
): string[] | null {
  if (!list.includes(segment)) return null
  if (list.length <= 1) return null
  return list.filter((s) => s !== segment)
}
