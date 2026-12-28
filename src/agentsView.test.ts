// agentsView tests (v2.0.0 / #128, plan issue F3 — the plan's "Indicated
// tests").
//
// Tests reconcileAgentsView's BEHAVIOR (the issue's acceptance rules), not
// implementation details:
//   - MEMBERSHIP (decision 3): a panel holds a row while presence reports a
//     known AI CLI OR its machine is out of idle on OSC evidence; the row
//     drops when both are gone;
//   - SCOPE: open workspaces only; LOCAL panels only (SSH panels never hold
//     a row — v2.5.0 defers hosts);
//   - ORDERING (decision 4): newest `lastSignalAt` first; a panel never
//     transitioned sorts by when its row appeared (`detectedAt`); stable for
//     equal keys (tree order);
//   - DETECTION CLOCK: a fresh row stamps `now`; a live row keeps its
//     original stamp across reconciles; a dead row leaves the clock (a
//     recreated panel restarts its timer);
//   - FOLDER: the panel's recorded workingDirectory ONLY with session
//     restore enabled (#27 — saved cwds must not pose as folders);
//   - UNREAD passthrough: the row underline reads the F1 model (the same
//     conjunction the pane ring uses).
//
// Boundary NOT tested here: the React renderings (docked section, separate
// view, Livebar) and the shell wiring that feeds the inputs.

import { describe, it, expect } from 'vitest'
import {
  reconcileAgentsView,
  emptyAgentsView,
  type AgentsViewInputs,
  type AgentsViewRuntime,
} from './agentsView'
import { initialUnreadMarkers, noteStatusTransition } from './unreadMarkers'
import type { AgentStatus } from './agentStatus'
import { emptyState, createWorkspace, addTab, splitPanel, renameTab } from './workspaces'
import type { WorkspaceState } from './workspaces'

function seq(...ids: string[]): () => string {
  let i = 0
  return () => ids[i++]
}

/// One local workspace ("ws-1") with one tab holding leaf "p-1".
function onePanelState(): WorkspaceState {
  return createWorkspace(emptyState, 'proj', seq('ws-1', 'tab-1', 'p-1'))
}

function inputs(overrides: Partial<AgentsViewInputs> = {}): AgentsViewInputs {
  return {
    state: onePanelState(),
    statuses: {} as Record<string, AgentStatus>,
    presence: {},
    lastSignalAt: {},
    unread: initialUnreadMarkers(),
    viewedPanelId: null,
    viewedPanels: new Set<string>(),
    sessionRestoreEnabled: false,
    ...overrides,
  }
}

describe('reconcileAgentsView — membership (decision 3)', () => {
  it('returns no rows for an empty world', () => {
    expect(reconcileAgentsView(emptyAgentsView, inputs(), 1000)).toEqual({
      rows: [],
      detectedAt: {},
    })
  })

  it('lists a panel with a known CLI in its foreground (rule a) even while idle', () => {
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ presence: { 'p-1': 'claude' } }),
      1000,
    )
    expect(next.rows).toHaveLength(1)
    expect(next.rows[0]).toMatchObject({
      panelId: 'p-1',
      agentType: 'claude',
      status: 'idle',
      workspaceId: 'ws-1',
      workspace: 'proj',
      tabId: 'tab-1',
      tab: 'Tab 1',
    })
  })

  it('lists a panel whose machine is out of idle without presence (rule b) as OSC-evidence only', () => {
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ statuses: { 'p-1': 'needs-attention' } }),
      1000,
    )
    expect(next.rows).toHaveLength(1)
    expect(next.rows[0].agentType).toBeNull()
    expect(next.rows[0].status).toBe('needs-attention')
  })

  it('drops the row when presence is gone AND the machine is back to idle', () => {
    const first = reconcileAgentsView(
      emptyAgentsView,
      inputs({ presence: { 'p-1': 'claude' } }),
      1000,
    )
    const next = reconcileAgentsView(first, inputs(), 2000)
    expect(next.rows).toEqual([])
    expect(next.detectedAt).toEqual({})
  })
})

describe('reconcileAgentsView — scope', () => {
  it('ignores panels of CLOSED workspaces (their shells are gone)', () => {
    const state = onePanelState()
    const closed: WorkspaceState = {
      ...state,
      openIds: [],
      activeId: null,
    }
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state: closed, presence: { 'p-1': 'claude' } }),
      1000,
    )
    expect(next.rows).toEqual([])
  })

  it('never lists SSH panels (local agents only — v2.5.0 defers hosts)', () => {
    const state = onePanelState()
    const ssh: WorkspaceState = {
      ...state,
      workspaces: state.workspaces.map((w) => ({
        ...w,
        panels: [{ id: 'p-1', sshTarget: 'adam@host' }],
      })),
    }
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state: ssh, presence: { 'p-1': 'claude' } }),
      1000,
    )
    expect(next.rows).toEqual([])
  })

  it('lists panels from every OPEN workspace', () => {
    let state = onePanelState()
    state = createWorkspace(state, 'other', seq('ws-2', 'tab-w2', 'p-w2'))
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({
        state,
        presence: { 'p-1': 'claude', 'p-w2': 'codex' },
      }),
      1000,
    )
    expect(next.rows.map((r) => r.panelId).sort()).toEqual(['p-1', 'p-w2'])
  })

  it('covers every panel of every tab of an open workspace', () => {
    let state = onePanelState()
    state = addTab(state, 'ws-1', seq('tab-2', 'p-t2'))
    state = splitPanel(state, 'ws-1', 'horizontal', seq('s-1', 'p-t2b'))
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({
        state,
        presence: { 'p-1': 'claude', 'p-t2': 'claude', 'p-t2b': 'claude' },
      }),
      1000,
    )
    expect(next.rows).toHaveLength(3)
  })
})

describe('reconcileAgentsView — ordering (decision 4)', () => {
  function twoPanelState(): WorkspaceState {
    let state = onePanelState()
    state = splitPanel(state, 'ws-1', 'horizontal', seq('s-1', 'p-2'))
    return state
  }

  it('sorts newest signal first', () => {
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({
        state: twoPanelState(),
        presence: { 'p-1': 'claude', 'p-2': 'claude' },
        lastSignalAt: { 'p-1': 5000, 'p-2': 2000 },
      }),
      6000,
    )
    expect(next.rows.map((r) => r.panelId)).toEqual(['p-1', 'p-2'])
  })

  it('orders a never-transitioned panel by when its row appeared', () => {
    // First reconcile at 1000 stamps both rows' detectedAt; a later
    // reconcile sees p-1 signaled at 1500, p-2 never signaled — p-1 leads.
    const first = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state: twoPanelState(), presence: { 'p-1': 'claude', 'p-2': 'claude' } }),
      1000,
    )
    const next = reconcileAgentsView(
      first,
      inputs({
        state: twoPanelState(),
        presence: { 'p-1': 'claude', 'p-2': 'claude' },
        statuses: { 'p-1': 'working' },
        lastSignalAt: { 'p-1': 1500 },
      }),
      2000,
    )
    expect(next.rows.map((r) => r.panelId)).toEqual(['p-1', 'p-2'])
    expect(next.rows[1].detectedAt).toBe(1000)
  })

  it('keeps tree order for equal sort keys (stable sort)', () => {
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state: twoPanelState(), presence: { 'p-1': 'claude', 'p-2': 'claude' } }),
      1000,
    )
    expect(next.rows.map((r) => r.panelId)).toEqual(['p-1', 'p-2'])
  })
})

describe('reconcileAgentsView — the detection clock', () => {
  it('stamps a fresh row with now and keeps the stamp while it stays alive', () => {
    const first = reconcileAgentsView(
      emptyAgentsView,
      inputs({ presence: { 'p-1': 'claude' } }),
      1000,
    )
    expect(first.rows[0].detectedAt).toBe(1000)
    const second = reconcileAgentsView(
      first,
      inputs({ presence: { 'p-1': 'claude' }, statuses: { 'p-1': 'working' } }),
      9000,
    )
    expect(second.rows[0].detectedAt).toBe(1000)
    expect(second.detectedAt['p-1']).toBe(1000)
  })

  it('restarts the timer for a RECREATED panel (dead then alive again)', () => {
    const first = reconcileAgentsView(
      emptyAgentsView,
      inputs({ presence: { 'p-1': 'claude' } }),
      1000,
    )
    // The row drops (presence gone, machine idle) and so does its clock.
    const dead = reconcileAgentsView(first, inputs(), 2000)
    expect(dead.detectedAt['p-1']).toBeUndefined()
    // Alive again — a fresh session should read as fresh.
    const reborn = reconcileAgentsView(dead, inputs({ presence: { 'p-1': 'claude' } }), 3000)
    expect(reborn.rows[0].detectedAt).toBe(3000)
  })
})

describe('reconcileAgentsView — folder', () => {
  function withCwd(state: WorkspaceState): WorkspaceState {
    return {
      ...state,
      workspaces: state.workspaces.map((w) => ({
        ...w,
        panels: [{ id: 'p-1', workingDirectory: '/home/adam/proj' }],
      })),
    }
  }

  it('shows the recorded workingDirectory only with session restore ENABLED', () => {
    const on = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state: withCwd(onePanelState()), presence: { 'p-1': 'claude' }, sessionRestoreEnabled: true }),
      1000,
    )
    expect(on.rows[0].folder).toBe('/home/adam/proj')

    // #27: with session restore off, saved cwds must not pose as folders.
    const off = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state: withCwd(onePanelState()), presence: { 'p-1': 'claude' }, sessionRestoreEnabled: false }),
      1000,
    )
    expect(off.rows[0].folder).toBeNull()
  })

  it('shows a null folder for a panel with no recorded cwd', () => {
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ presence: { 'p-1': 'claude' }, sessionRestoreEnabled: true }),
      1000,
    )
    expect(next.rows[0].folder).toBeNull()
  })
})

describe('reconcileAgentsView — unread underline', () => {
  it('underlines a marked needs-attention panel the user has not viewed', () => {
    let unread = initialUnreadMarkers()
    unread = noteStatusTransition(unread, 'p-1', 'needs-attention', false, 900)
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ statuses: { 'p-1': 'needs-attention' }, unread }),
      1000,
    )
    expect(next.rows[0].unread).toBe(true)
  })

  it('never underlines the currently viewed panel', () => {
    let unread = initialUnreadMarkers()
    unread = noteStatusTransition(unread, 'p-1', 'needs-attention', false, 900)
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ statuses: { 'p-1': 'needs-attention' }, unread, viewedPanels: new Set(['p-1']) }),
      1000,
    )
    expect(next.rows[0].unread).toBe(false)
  })

  it('hides the underline when the machine is out of needs-attention', () => {
    let unread = initialUnreadMarkers()
    unread = noteStatusTransition(unread, 'p-1', 'needs-attention', false, 900)
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ statuses: { 'p-1': 'working' }, unread }),
      1000,
    )
    expect(next.rows[0].unread).toBe(false)
  })
})

describe('reconcileAgentsView — tab naming', () => {
  it('uses the tab display name when the tab is named', () => {
    let state = onePanelState()
    state = addTab(state, 'ws-1', seq('tab-2', 'p-t2'))
    state = renameTab(state, 'ws-1', 'tab-2', 'build')
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state, presence: { 'p-t2': 'claude' } }),
      1000,
    )
    expect(next.rows[0].tab).toBe('build')
  })

  it('falls back to the positional name for an unnamed tab', () => {
    // A hand-built tab without `name` — the pre-naming shape.
    const state: WorkspaceState = {
      ...onePanelState(),
      workspaces: [
        {
          id: 'ws-1',
          name: 'proj',
          tabs: [{ id: 'tab-1', layout: { kind: 'leaf', id: 'p-1' } }],
        },
      ],
    }
    const next = reconcileAgentsView(
      emptyAgentsView,
      inputs({ state, presence: { 'p-1': 'claude' } }),
      1000,
    )
    expect(next.rows[0].tab).toBe('Tab 1')
  })
})

describe('reconcileAgentsView — runtime purity', () => {
  it('does not mutate the previous runtime', () => {
    const prev: AgentsViewRuntime = { rows: [], detectedAt: { 'p-1': 500 } }
    reconcileAgentsView(prev, inputs({ presence: { 'p-1': 'claude' } }), 1000)
    expect(prev.detectedAt['p-1']).toBe(500)
    expect(prev.rows).toEqual([])
  })
})
