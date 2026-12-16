// herdrImport — the herdr importer's TS twin (v2.1.0, story #65), mirroring
// store_core::herdr_import ("same interface and parse → plan → apply
// pipeline as CmuxImporter", plan decision 1): the plan reuses cmux's plan
// shape, the apply machinery is cmuxImport's own applyImportPlanWithSuffix
// with the `from herdr` suffix (collisions: `X from herdr` → `X from herdr
// 2`, numbered, never overwriting), and parity is enforced against the SAME
// committed golden the Rust suite reads
// (`src/fixtures/herdr-plan-golden.json` — drift between the two importers
// breaks one suite before a release).
//
// The session store arrives as a STRING (`null` = file absent → an empty
// plan, a no-op apply) — a thin Rust command (read_herdr_import_sources,
// read-only) hands the contents over. This module is PURE like cmuxImport:
// no I/O imports, no input mutation, and a malformed PRESENT file throws a
// clear error naming herdr BEFORE any state is touched. Per-entry damage is
// tolerated (a workspace without a name, a junk entry, an extra referencing
// an unknown workspace — skipped), per-file damage is not.
//
// Semantics (the unofficial format is pinned by the committed fixture,
// `src/fixtures/herdr-session.json` — SYNTHETIC, see its `_note`; a real
// capture re-cuts fixture + golden together, never one side alone):
// - each herdr workspace becomes one umux workspace, in source order;
// - ONE umux tab per herdr PANE (a tab without a `panes` array is its own
//   single pane — the tmux-style window), named from the pane's title, the
//   tab's title as the fallback; the pane's `cwd` onto the panel (the tab's
//   `cwd` as the next fallback; the workspace's cwd reaches the FIRST tab
//   only at apply time, through the shared machinery's fallback);
// - a workspace with no (readable) tabs imports as one unnamed tab carrying
//   the workspace's cwd — the cmux no-panels precedent;
// - colors land on the nearest fixed palette entry through the SAME frozen
//   mapping as cmux (plan decision 5 — the import-time contract does not
//   move; custom colors are a UI feature, #140);
// - the two opt-in extras (plan decision 3) are PARSE-TIME flags: with a
//   flag on, each matching `worktrees` / `agentSessions` entry adds ONE
//   more named TAB — with its recorded path as the working directory — to
//   the imported workspace the entry names (its `workspace` field; entries
//   referencing an unknown workspace are skipped). They import as LAYOUT
//   ONLY: nothing is spawned, no Storestation session is created, agent
//   sessions are just tab definitions.

import {
  nearestPaletteColor,
  defaultGenId,
  type WorkspaceState,
} from './workspaces'
import {
  applyImportPlanWithSuffix,
  type CmuxImportPlan,
  type CmuxImportTab,
  type CmuxImportWorkspace,
} from './cmuxImport'

/// The parse-time opt-in flags (plan decision 3). Both default OFF — the
/// base import is workspaces, tabs, panes and directories only.
export type HerdrImportOpts = {
  worktreeCheckouts: boolean
  agentSessions: boolean
}

export const defaultHerdrImportOpts: HerdrImportOpts = {
  worktreeCheckouts: false,
  agentSessions: false,
}

/// Parse herdr's saved session store (as a string; null = file absent)
/// into an import plan. Throws a clear Error naming herdr, mirroring the
/// cmux messages — per-FILE damage only; damaged entries are skipped.
export function parseHerdrSources(
  sessionJson: string | null,
  opts: HerdrImportOpts = defaultHerdrImportOpts,
): CmuxImportPlan {
  const session = parseJsonFile(sessionJson, 'herdr session store')

  const workspaces: CmuxImportWorkspace[] = []
  if (session != null) {
    if (typeof session !== 'object' || Array.isArray(session)) {
      throw new Error(
        'herdr session store is malformed: expected an object at the top level',
      )
    }
    const obj = session as Record<string, unknown>
    const rawWorkspaces = obj['workspaces']
    if (rawWorkspaces != null && !Array.isArray(rawWorkspaces)) {
      throw new Error(
        'herdr session store is malformed: "workspaces" must be an array',
      )
    }
    ;(rawWorkspaces as unknown[] | null)?.forEach((raw, i) => {
      if (raw == null || typeof raw !== 'object') return
      const w = raw as Record<string, unknown>
      const name = nonEmpty(w['name'])
      if (name == null) return
      const cwd = typeof w['cwd'] === 'string' ? (w['cwd'] as string) : null
      workspaces.push({
        // Source-position id, cmux's `session-{i}` precedent — the raw
        // index, damaged entries included.
        id: `herdr-${i}`,
        title: name,
        cwd,
        tabs: parseWorkspaceTabs(w, cwd),
        // The frozen nearest-palette mapping (plan decision 5) — identical
        // to cmux's, so the goldens stay comparable.
        color: nearestPaletteColor(
          typeof w['color'] === 'string' ? (w['color'] as string) : null,
        ),
      })
    })

    // The opt-in extras (parse-time flags): layout-only tabs appended AFTER
    // the workspace's pane tabs, worktrees before agent sessions.
    if (opts.worktreeCheckouts) {
      appendExtraTabs(workspaces, obj['worktrees'], (rec) => {
        const path = nonEmpty(rec['path'])
        if (path == null) return null
        // A branch names the tab; a bare checkout falls back to its path —
        // always named, per plan decision 3.
        const name = nonEmpty(rec['branch']) ?? path
        return { name, directory: path }
      })
    }
    if (opts.agentSessions) {
      appendExtraTabs(workspaces, obj['agentSessions'], (rec) => {
        // Title first, the agent CLI as the fallback; an entry with neither
        // is skipped (the extras import as NAMED tabs, per plan decision 3).
        const name = nonEmpty(rec['title']) ?? nonEmpty(rec['cli'])
        if (name == null) return null
        const cwd = typeof rec['cwd'] === 'string' ? (rec['cwd'] as string) : null
        return { name, directory: cwd }
      })
    }
  }

  // herdr has no groups — the plan's groups stay empty (an empty-plan apply
  // is a no-op, the shared machinery's contract).
  return { workspaces, groups: [] }
}

function parseJsonFile(text: string | null, label: string): unknown {
  if (text == null) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`${label} is malformed: not valid JSON`)
  }
}

/** The TS twin of the Rust `non_empty` helper: a string that is not the
 * EMPTY string; null otherwise. Deliberately NOT trimming — the Rust twin
 * keeps a whitespace-only string verbatim, and parity demands the same
 * tolerance on both sides. */
function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** A string that carries content after trimming; null otherwise. The TS
 * twin of the Rust `trimmed` helper. */
function trimmed(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const t = value.trim()
  return t === '' ? null : t
}

/// One workspace's tabs: one entry per PANE, flattened in source order.
/// A tab whose `panes` is missing, not an array, or EMPTY is its own single
/// pane (the tmux-style window); a non-object pane entry contributes the
/// tab's own title/cwd — the same tolerance the Rust twin ships. A
/// workspace whose tabs flattened to nothing imports as one unnamed tab
/// carrying the workspace's cwd — the cmux no-panels precedent.
function parseWorkspaceTabs(
  w: Record<string, unknown>,
  cwd: string | null,
): CmuxImportTab[] {
  const rawTabs = Array.isArray(w['tabs']) ? (w['tabs'] as unknown[]) : null
  const tabs: CmuxImportTab[] = []
  if (rawTabs != null && rawTabs.length > 0) {
    for (const tab of rawTabs) {
      if (tab == null || typeof tab !== 'object') continue
      const t = tab as Record<string, unknown>
      const tabTitle = trimmed(t['title'])
      const tabCwd = typeof t['cwd'] === 'string' ? (t['cwd'] as string) : null
      const rawPanes = Array.isArray(t['panes']) ? (t['panes'] as unknown[]) : null
      if (rawPanes != null && rawPanes.length > 0) {
        for (const pane of rawPanes) {
          const p = pane != null && typeof pane === 'object' ? (pane as Record<string, unknown>) : null
          tabs.push({
            name: (p != null ? trimmed(p['title']) : null) ?? tabTitle,
            directory:
              (p != null && typeof p['cwd'] === 'string'
                ? (p['cwd'] as string)
                : null) ?? tabCwd,
          })
        }
      } else {
        // No panes array (or an explicit empty one): the tab IS the pane.
        tabs.push({ name: tabTitle, directory: tabCwd })
      }
    }
  }
  if (tabs.length === 0) {
    tabs.push({ name: null, directory: cwd })
  }
  return tabs
}

/// Append the opt-in extras as additional named tabs. `extra` maps an entry
/// record to its (name, directory); entries referencing an unknown
/// workspace (or without a `workspace` field at all) are skipped —
/// per-entry damage tolerance, never a guess at a target.
function appendExtraTabs(
  workspaces: CmuxImportWorkspace[],
  entries: unknown,
  extra: (rec: Record<string, unknown>) => { name: string; directory: string | null } | null,
): void {
  if (!Array.isArray(entries)) return
  for (const raw of entries) {
    if (raw == null || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const target = rec['workspace']
    if (typeof target !== 'string') continue
    const result = extra(rec)
    if (result == null) continue
    const ws = workspaces.find((w) => w.title === target)
    if (ws != null) ws.tabs.push({ name: result.name, directory: result.directory })
  }
}

/// Apply a herdr plan to the LIVE tree: the shared apply machinery with the
/// herdr collision suffix (`X from herdr`, then `X from herdr 2`, …).
/// Returns the SAME state object for an empty plan (nothing to do); nothing
/// here touches I/O.
export function applyHerdrImportPlan(
  state: WorkspaceState,
  plan: CmuxImportPlan,
  genId: () => string = defaultGenId,
): WorkspaceState {
  return applyImportPlanWithSuffix(state, plan, 'from herdr', genId)
}
