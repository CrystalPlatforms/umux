// herdrImport — unit suite (v2.1.0, #65). The TS twin of the Rust module
// tests (store_core/src/herdr_import.rs, T-H1…T-H10): the two importers
// share the fixtures and the golden (herdrParity.test.ts ↔ herdr_parity.rs),
// and their BEHAVIOR contracts are mirrored test for test — drift breaks
// one suite before a release.
//
// Assumptions encoded (mirroring the Rust state-before-RED):
//  - The session store arrives as a STRING; `null` = file absent → an empty
//    plan, and an empty-plan apply is a NO-OP (the same state object back).
//  - Per-FILE damage throws a clear error naming herdr, BEFORE any state
//    exists; per-ENTRY damage is skipped (a workspace without a name, a
//    junk entry, an extra referencing an unknown workspace).
//  - One umux tab per herdr PANE; a tab without panes IS its own pane; a
//    workspace with no readable tabs imports as one unnamed tab carrying
//    the workspace's cwd (the cmux no-panels precedent).
//  - Colors land on the nearest fixed palette entry (the FROZEN mapping,
//    plan decision 5 — identical to cmux's, so the goldens stay comparable).
//  - The workspace NAME keeps a whitespace-only string VERBATIM (non_empty
//    does NOT trim — the Rust twin's tolerance, pinned here); the tab/pane
//    TITLES do trim (a blank pane title falls back to the tab's title).
//  - The two opt-in extras (plan decision 3) are PARSE-TIME flags, both
//    default OFF: each flag adds ITS named tabs only (worktrees first, then
//    agent sessions), LAYOUT ONLY — nothing spawned.
//  - Apply rides the shared, suffix-parameterized machinery with
//    `from herdr` (X → X from herdr → X from herdr 2, never overwriting);
//    the cmux wrapper keeps `from cmux`.
//  - The read-only proof: the source STRINGS are identical after a full
//    parse + apply — no I/O, no input mutation.

import { describe, it, expect } from 'vitest'
import {
  applyHerdrImportPlan,
  defaultHerdrImportOpts,
  parseHerdrSources,
  type HerdrImportOpts,
} from './herdrImport'
import { applyImportPlan } from './cmuxImport'
import { emptyState, type WorkspaceState } from './workspaces'
import sessionFixture from './fixtures/herdr-session.json'

/// Deterministic id generator over a counter (tests stay pure; apply consumes
/// many ids — ws id, seed tab + leaf, then tab + leaf per extra tab).
function counterGen(): () => string {
  let n = 0
  return () => `gen-${++n}`
}

describe('parseHerdrSources (#65, the Rust T-H twins)', () => {
  // T-H1: the absent source is NORMAL.
  it('a null source yields an empty plan, and its apply is a no-op', () => {
    const plan = parseHerdrSources(null)
    expect(plan.workspaces).toEqual([])
    expect(plan.groups).toEqual([])

    const live = emptyState
    const out = applyHerdrImportPlan(live, plan, counterGen())
    expect(out).toBe(live) // the SAME object — nothing to do
  })

  // T-H2: per-file damage (bad JSON) names herdr.
  it('a malformed PRESENT store throws naming herdr and "not valid JSON"', () => {
    let message = ''
    try {
      parseHerdrSources('{ not json')
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).toContain('herdr')
    expect(message).toContain('not valid JSON')
  })

  // T-H3: wrong top-level shape.
  it('a non-object store throws the exact top-level message', () => {
    expect(() => parseHerdrSources('[]')).toThrow(
      'herdr session store is malformed: expected an object at the top level',
    )
  })

  // T-H4: "workspaces" of the wrong shape.
  it('a non-array "workspaces" throws the exact shape message', () => {
    expect(() => parseHerdrSources('{"workspaces": 5}')).toThrow(
      'herdr session store is malformed: "workspaces" must be an array',
    )
  })

  // T-H5: happy path — one tab per pane, title fallbacks, directories,
  // colors onto the frozen palette.
  it('parses panes, tabs, directories and colors (the Rust happy path verbatim)', () => {
    const session = JSON.stringify({
      version: 1,
      workspaces: [
        {
          name: 'Alpha',
          cwd: '~/work/alpha',
          color: '#e14f3f',
          tabs: [
            {
              title: 'dev',
              panes: [
                { title: 'shell', cwd: '~/work/alpha' },
                { cwd: '~/work/alpha/server' },
              ],
            },
            { title: 'logs', cwd: '/var/log/alpha' },
          ],
        },
        { name: 'Beta', cwd: '~/work/beta', color: '#4ade80' },
        { name: 'Gamma', cwd: '~/work/gamma', color: 'junk' },
      ],
    })
    const plan = parseHerdrSources(session)

    expect(plan.workspaces).toHaveLength(3)
    expect(plan.groups).toEqual([]) // herdr has no groups

    const alpha = plan.workspaces[0]
    expect(alpha.id).toBe('herdr-0') // the raw source index
    expect(alpha.title).toBe('Alpha')
    expect(alpha.cwd).toBe('~/work/alpha')
    // Off-palette red → the nearest palette entry (the frozen mapping).
    expect(alpha.color).toBe('#ef4444')
    expect(alpha.tabs).toEqual([
      { name: 'shell', directory: '~/work/alpha' },
      // A blank pane title falls back to the tab's title…
      { name: 'dev', directory: '~/work/alpha/server' },
      // …and a tab with no panes IS its own pane.
      { name: 'logs', directory: '/var/log/alpha' },
    ])

    // No tabs array → one unnamed tab carrying the workspace's cwd.
    const beta = plan.workspaces[1]
    expect(beta.tabs).toEqual([{ name: null, directory: '~/work/beta' }])
    // An exact palette hex passes through; junk imports colorless.
    expect(beta.color).toBe('#4ade80')
    expect(plan.workspaces[2].color).toBeNull()
  })

  // The parity-sensitive tolerance: non_empty does NOT trim.
  it('a whitespace-only workspace NAME is kept verbatim (non_empty never trims)', () => {
    const plan = parseHerdrSources(
      JSON.stringify({
        workspaces: [
          { name: '   ', cwd: '~/work/spaces' },
          { name: 'Kept', cwd: '~/work/kept' },
        ],
      }),
    )
    expect(plan.workspaces).toHaveLength(2)
    expect(plan.workspaces[0].title).toBe('   ')
    expect(plan.workspaces[0].id).toBe('herdr-0')
    expect(plan.workspaces[1].title).toBe('Kept')
  })

  it('a whitespace-only PANE title falls back to the tab title (titles DO trim)', () => {
    const plan = parseHerdrSources(
      JSON.stringify({
        workspaces: [
          {
            name: 'Ws',
            tabs: [{ title: 'fallback', panes: [{ title: '   ', cwd: '~/w' }] }],
          },
        ],
      }),
    )
    expect(plan.workspaces[0].tabs).toEqual([{ name: 'fallback', directory: '~/w' }])
  })

  // T-H6: per-entry damage is tolerated, ids keep the RAW index.
  it('skips damaged entries; a tabs-less workspace falls back to one unnamed tab', () => {
    const session = JSON.stringify({
      workspaces: [
        { cwd: '~/no-name' },
        { name: 'Hollow', tabs: [{ panes: [] }, 5] },
        7,
        { name: 'Explicit', tabs: [] },
      ],
    })
    const plan = parseHerdrSources(session)

    expect(plan.workspaces).toHaveLength(2)
    expect(plan.workspaces[0].id).toBe('herdr-1') // the raw index, damage included
    expect(plan.workspaces[0].title).toBe('Hollow')
    expect(plan.workspaces[0].tabs).toEqual([{ name: null, directory: null }])
    expect(plan.workspaces[1].title).toBe('Explicit')
    expect(plan.workspaces[1].tabs).toEqual([{ name: null, directory: null }])
  })

  // T-H7: the opt-in extras follow the FOUR-WAY matrix.
  it('the extras flags follow the four-way matrix (off/on × worktrees/agents)', () => {
    const session = JSON.stringify({
      workspaces: [
        {
          name: 'Alpha',
          cwd: '~/work/alpha',
          tabs: [{ panes: [{ title: 'shell', cwd: '~/work/alpha' }] }],
        },
      ],
      worktrees: [
        { workspace: 'Alpha', branch: 'feature/extract', path: '~/work/alpha-feature' },
        { workspace: 'Nope', branch: 'main', path: '~/work/orphan' },
      ],
      agentSessions: [
        { workspace: 'Alpha', cli: 'claude', title: 'Claude', cwd: '~/work/alpha' },
        { workspace: 'Alpha', cli: 'codex', title: '', cwd: '' },
      ],
    })
    const parse = (opts: HerdrImportOpts) => parseHerdrSources(session, opts).workspaces[0]

    // off/off (the default): no extra tabs anywhere.
    const base = parse(defaultHerdrImportOpts)
    expect(base.tabs).toHaveLength(1)

    // on/off: only the worktree tab (the unmatched entry is skipped).
    const wt = parse({ ...defaultHerdrImportOpts, worktreeCheckouts: true })
    expect(wt.tabs).toEqual([
      { name: 'shell', directory: '~/work/alpha' },
      { name: 'feature/extract', directory: '~/work/alpha-feature' },
    ])

    // off/on: only the agent-session tabs (the blank title falls back to
    // the cli name; a blank directory is kept verbatim — the cmux contract).
    const ag = parse({ ...defaultHerdrImportOpts, agentSessions: true })
    expect(ag.tabs).toEqual([
      { name: 'shell', directory: '~/work/alpha' },
      { name: 'Claude', directory: '~/work/alpha' },
      { name: 'codex', directory: '' },
    ])

    // on/on: worktrees land first, then agent sessions.
    const both = parse({ worktreeCheckouts: true, agentSessions: true })
    expect(both.tabs.map((t) => t.name)).toEqual([
      'shell',
      'feature/extract',
      'Claude',
      'codex',
    ])
  })

  // T-H8: an extra without a workspace reference is skipped — never a guess.
  it('extras without a workspace reference are skipped', () => {
    const plan = parseHerdrSources(
      JSON.stringify({
        workspaces: [{ name: 'Alpha' }],
        worktrees: [{ branch: 'main', path: '~/somewhere' }],
        agentSessions: [{ cli: 'claude', title: 'Lost', cwd: '~/x' }],
      }),
      { worktreeCheckouts: true, agentSessions: true },
    )
    expect(plan.workspaces[0].tabs).toEqual([{ name: null, directory: null }])
  })

  // The committed synthetic fixture parses exactly as its golden's plan
  // records (the `_note` key skipped; the damaged ""-named workspace out).
  it('parses the committed fixture in source order, skipping the unnamed entry', () => {
    const plan = parseHerdrSources(JSON.stringify(sessionFixture))
    expect(plan.workspaces.map((w) => [w.id, w.title])).toEqual([
      ['herdr-0', 'Alpha'],
      ['herdr-1', 'Beta'],
      ['herdr-3', 'Gamma'],
    ])
    // Gamma's pane title is blank AND its tab is titleless → unnamed.
    expect(plan.workspaces[2].tabs).toEqual([{ name: null, directory: '~/work/gamma' }])
  })
})

describe('applyHerdrImportPlan (#65, the Rust T-H9/T-H10 twins)', () => {
  // T-H9: collisions ride the shared machinery with the herdr suffix.
  it('collisions suffix from herdr, numbered, never overwriting', () => {
    const plan = parseHerdrSources(
      JSON.stringify({ workspaces: [{ name: 'Alpha' }, { name: 'Alpha' }] }),
    )
    const live: WorkspaceState = {
      ...emptyState,
      workspaces: [{ id: 'live-1', name: 'Alpha' }],
      order: ['live-1'],
    }
    const out = applyHerdrImportPlan(live, plan, counterGen())
    expect(out.workspaces.map((w) => w.name)).toEqual([
      'Alpha',
      'Alpha from herdr',
      'Alpha from herdr 2',
    ])
  })

  // T-H10: the parameterization changed nothing for cmux.
  it('the cmux apply wrapper keeps its own suffix', () => {
    const plan = parseHerdrSources(JSON.stringify({ workspaces: [{ name: 'Alpha' }] }))
    const live: WorkspaceState = {
      ...emptyState,
      workspaces: [{ id: 'live-1', name: 'Alpha' }],
      order: ['live-1'],
    }
    const out = applyImportPlan(live, plan, counterGen())
    expect(out.workspaces.map((w) => w.name)).toEqual(['Alpha', 'Alpha from cmux'])
  })

  // The read-only proof (the cmux suite's contract): the source strings are
  // byte-identical after a full parse + apply.
  it('leaves the source STRINGS byte-identical (pure, no I/O, no mutation)', () => {
    const sessionText = JSON.stringify(sessionFixture)
    const plan = parseHerdrSources(sessionText)
    const live = emptyState
    applyHerdrImportPlan(live, plan, counterGen())
    expect(JSON.parse(sessionText)).toEqual(sessionFixture)
  })
})
