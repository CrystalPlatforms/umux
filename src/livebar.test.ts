// livebar tests (v2.0.0 / #181–#183, plan issue F6 — the plan's "Indicated
// tests").
//
// The LivebarPanel controller is deliberately DOM-free and Tauri-free, so
// these tests record hook calls instead of touching a window. Behavior
// pinned (the follow-up 6634ff0's clock + dedupe contract):
//   - rows render through the shared segment renderer, IN CONFIG ORDER;
//   - the menu mirror renders at the FROZEN `menuNow` — the moment of the
//     last REAL data change, not of the last push;
//   - a heartbeat (fresh `now`, unchanged data) re-renders the ticking
//     timer but NEVER re-pushes the native menu (the dedupe: an unchanged
//     agent stream must not churn the tray);
//   - a real data change (row/status/segments) moves the frozen moment and
//     re-pushes;
//   - the local second-tick re-renders ONLY (a pure timer tick never
//     touches the menu).
//
// Boundary NOT tested here: the DOM drawing and the Tauri `livebar_update`
// push (the Rust side coalesces bursts on its own — livebar.rs's tests).

import { describe, it, expect } from 'vitest'
import { LivebarPanel, type LivebarHooks, type RenderedLivebarRow } from './livebar'
import type { LivebarMenuRow, LivebarRowData } from './livebarSegments'

function row(overrides: Partial<LivebarRowData> = {}): LivebarRowData {
  return {
    panelId: 'p-1',
    status: 'working',
    agentType: 'claude',
    workspace: 'proj',
    tab: 'Tab 1',
    folder: '/home/adam/proj',
    branch: null,
    worktree: null,
    unread: false,
    detectedAt: 1_000_000,
    now: 1_000_000,
    ...overrides,
  }
}

function recording() {
  const renders: RenderedLivebarRow[][] = []
  const menuPushes: { rows: LivebarMenuRow[]; segments: string[] }[] = []
  const hooks: LivebarHooks = {
    render: (rows) => renders.push(rows),
    pushToMenu: (rows, segments) => menuPushes.push({ rows, segments }),
  }
  return { panel: new LivebarPanel(hooks), renders, menuPushes }
}

const DEFAULT_SEGMENTS = ['agent-status', 'workspace', 'folder']
const SEGMENTS_WITH_TIMER = [...DEFAULT_SEGMENTS, 'time-running']

describe('LivebarPanel.update', () => {
  it('renders the rows and mirrors the menu once', () => {
    const { panel, renders, menuPushes } = recording()
    panel.update([row({ now: 1_005_000 })], DEFAULT_SEGMENTS, 1_005_000)
    expect(renders).toHaveLength(1)
    expect(renders[0]).toEqual([
      {
        id: 'p-1',
        // The status rides the rendered row — the dot + status coloring read
        // it (the popover AND the panel draw the state chip from it).
        status: 'working',
        unread: false,
        cells: [
          { segment: 'agent-status', text: 'working' },
          { segment: 'workspace', text: 'proj' },
          { segment: 'folder', text: 'adam/proj' },
        ],
      },
    ])
    expect(menuPushes).toHaveLength(1)
    expect(menuPushes[0].segments).toEqual(DEFAULT_SEGMENTS)
    expect(menuPushes[0].rows.map((r) => r.id)).toEqual(['p-1'])
    // The menu wire carries the status too (livebar_macos renders the dot
    // from it; the plain menu ignores it).
    expect(menuPushes[0].rows[0].status).toBe('working')
  })

  it('renders the ticking timer at the push moment, in EPOCH ms', () => {
    const { panel, renders } = recording()
    panel.update([row({ detectedAt: 1_000_000, now: 1_005_000 })], SEGMENTS_WITH_TIMER, 1_005_000)
    const timer = renders[0][0].cells.find((c) => c.segment === 'time-running')
    expect(timer).toBeDefined()
    expect(timer?.text).toBe('5s')
  })

  it('freezes the menu at the data-change moment (frozen menuNow)', () => {
    const { panel, menuPushes } = recording()
    // Real data at T=1_005_000: the menu's timer reads 5s.
    panel.update(
      [row({ detectedAt: 1_000_000, unread: true })],
      SEGMENTS_WITH_TIMER,
      1_005_000,
    )
    const first = menuPushes[0].rows[0].cells.find((c) => c.segment === 'time-running')
    expect(first?.text).toBe('5s')
    expect(menuPushes[0].rows[0].unread).toBe(true)

    // A real change at T=2_000_000: the menu re-renders at the CHANGE's
    // moment, not at some later heartbeat's.
    panel.update(
      [row({ detectedAt: 1_000_000, status: 'needs-attention', unread: true })],
      SEGMENTS_WITH_TIMER,
      2_000_000,
    )
    expect(menuPushes).toHaveLength(2)
    const second = menuPushes[1].rows[0].cells.find((c) => c.segment === 'time-running')
    expect(second?.text).toBe('16m 40s')
    expect(
      menuPushes[1].rows[0].cells.find((c) => c.segment === 'agent-status')?.text,
    ).toBe('needs input')
  })

  it('a heartbeat that changed nothing re-renders but NEVER re-pushes the menu', () => {
    const { panel, renders, menuPushes } = recording()
    const rows = [row({ detectedAt: 1_000_000 })]
    panel.update(rows, SEGMENTS_WITH_TIMER, 1_005_000)
    // The 2s heartbeat: same data, only `now` moved.
    panel.update(rows.map((r) => ({ ...r, now: 1_007_000 })), SEGMENTS_WITH_TIMER, 1_007_000)
    panel.update(rows.map((r) => ({ ...r, now: 1_009_000 })), SEGMENTS_WITH_TIMER, 1_009_000)
    // The panel kept ticking locally…
    expect(renders).toHaveLength(3)
    const lastTimer = renders[2][0].cells.find((c) => c.segment === 'time-running')
    expect(lastTimer?.text).toBe('9s')
    // …but the native menu stayed quiet (one push for one data state).
    expect(menuPushes).toHaveLength(1)
  })

  it('a new row (or a dropped one) re-pushes the menu', () => {
    const { panel, menuPushes } = recording()
    panel.update([row()], DEFAULT_SEGMENTS, 1_000)
    panel.update([row(), row({ panelId: 'p-2', workspace: 'other' })], DEFAULT_SEGMENTS, 2_000)
    expect(menuPushes).toHaveLength(2)
    expect(menuPushes[1].rows.map((r) => r.id)).toEqual(['p-1', 'p-2'])
  })

  it('a status flip re-pushes the menu with the new text', () => {
    const { panel, menuPushes } = recording()
    panel.update([row({ status: 'working' })], DEFAULT_SEGMENTS, 1_000)
    panel.update([row({ status: 'needs-attention', unread: true })], DEFAULT_SEGMENTS, 2_000)
    expect(menuPushes).toHaveLength(2)
    expect(
      menuPushes[1].rows[0].cells.find((c) => c.segment === 'agent-status')?.text,
    ).toBe('needs input')
    expect(menuPushes[1].rows[0].unread).toBe(true)
    // The flip moves the STATUS on the wire — the dot + color follow it.
    expect(menuPushes[1].rows[0].status).toBe('needs-attention')
  })

  it('a segments change re-pushes the menu (one config drives panel + menu)', () => {
    const { panel, menuPushes } = recording()
    const rows = [row()]
    panel.update(rows, DEFAULT_SEGMENTS, 1_000)
    panel.update(rows, ['tab', 'agent-type'], 2_000)
    expect(menuPushes).toHaveLength(2)
    expect(menuPushes[1].segments).toEqual(['tab', 'agent-type'])
    expect(menuPushes[1].rows[0].cells.map((c) => c.segment)).toEqual(['tab', 'agent-type'])
  })
})

describe('LivebarPanel.tick', () => {
  it('re-renders ONLY — a pure timer tick never churns the native menu', () => {
    const { panel, renders, menuPushes } = recording()
    panel.update([row({ detectedAt: 1_000_000 })], SEGMENTS_WITH_TIMER, 1_000_000)
    panel.tick(1_001_000)
    panel.tick(1_002_000)
    expect(renders).toHaveLength(3)
    expect(renders[2][0].cells.find((c) => c.segment === 'time-running')?.text).toBe('2s')
    expect(menuPushes).toHaveLength(1)
  })
})

describe('LivebarPanel.renderRows', () => {
  it('renders the CURRENT rows at the caller-provided now (the jump path reads the cells)', () => {
    const { panel } = recording()
    panel.update([row({ detectedAt: 1_000_000 })], DEFAULT_SEGMENTS, 1_000_000)
    const at = panel.renderRows(1_001_500_000)
    expect(at).toHaveLength(1)
    expect(at[0].id).toBe('p-1')
    expect(at[0].cells.find((c) => c.segment === 'agent-status')?.text).toBe('working')
  })

  it('renders nothing before the first update', () => {
    const { panel } = recording()
    expect(panel.renderRows(1_000)).toEqual([])
  })
})
