// livebarSegments tests (v2.0.0 / #181–#183, plan issue F6, decision 8 — the
// plan's "Indicated tests").
//
// The renderer is the ONE source all three surfaces share (panel rows, tray
// menu labels, Settings preview), so these tests pin the shared contract:
//   - cells come back IN CONFIG ORDER, one per configured segment;
//   - blank cells produce an EMPTY text — the panel skips them when drawing
//     and the menu skips them when joining ("hidden without git");
//   - unknown segment names (a stale config entry) produce nothing;
//   - `unread` has no text of its own: the flag rides the row, the panel
//     underlines the whole row and the native menu prefixes "●";
//   - `time-running` renders from EPOCH ms (now - detectedAt) — the only
//     clock shared between the two windows — and a negative elapsed (clock
//     skew) clamps to 0s.
//
// Boundary NOT tested here: the DOM drawing (livebarEntry) and the Rust menu
// rendering (livebar.rs's own tests).

import { describe, it, expect } from 'vitest'
import {
  renderLivebarCells,
  formatLivebarUptime,
  type LivebarRowData,
} from './livebarSegments'

function row(overrides: Partial<LivebarRowData> = {}): LivebarRowData {
  return {
    panelId: 'p-1',
    status: 'working',
    agentType: 'claude',
    workspace: 'proj',
    tab: 'Tab 1',
    folder: '/home/adam/proj',
    branch: 'main',
    worktree: null,
    unread: false,
    detectedAt: 1_000_000,
    now: 1_000_000,
    ...overrides,
  }
}

const ALL = [
  'agent-status',
  'workspace',
  'folder',
  'tab',
  'agent-type',
  'git-branch',
  'worktree',
  'time-running',
  'unread',
] as const

describe('formatLivebarUptime', () => {
  it('formats seconds under a minute', () => {
    expect(formatLivebarUptime(0)).toBe('0s')
    expect(formatLivebarUptime(45_000)).toBe('45s')
    expect(formatLivebarUptime(59_999)).toBe('59s')
  })

  it('formats minutes with a padded seconds part', () => {
    expect(formatLivebarUptime(60_000)).toBe('1m 00s')
    expect(formatLivebarUptime(754_000)).toBe('12m 34s')
  })

  it('formats hours with padded minutes and seconds', () => {
    expect(formatLivebarUptime(3_723_000)).toBe('1h 02m 03s')
    expect(formatLivebarUptime(3661_000)).toBe('1h 01m 01s')
  })

  it('clamps a negative elapsed (clock skew) to 0s', () => {
    expect(formatLivebarUptime(-1)).toBe('0s')
    expect(formatLivebarUptime(-100_000)).toBe('0s')
  })
})

describe('renderLivebarCells', () => {
  it('renders one cell per configured segment, IN CONFIG ORDER', () => {
    const cells = renderLivebarCells(row({ now: 1_006_000 }), ['workspace', 'agent-status', 'time-running'])
    expect(cells).toEqual([
      { segment: 'workspace', text: 'proj' },
      { segment: 'agent-status', text: 'working' },
      { segment: 'time-running', text: '6s' },
    ])
  })

  it('renders every pool segment through its documented text', () => {
    const cells = renderLivebarCells(
      row({ status: 'needs-attention', now: 1_006_000, worktree: 'wt' }),
      [...ALL],
    )
    expect(cells).toEqual([
      { segment: 'agent-status', text: 'needs input' },
      { segment: 'workspace', text: 'proj' },
      { segment: 'folder', text: 'adam/proj' },
      { segment: 'tab', text: 'Tab 1' },
      { segment: 'agent-type', text: 'claude' },
      { segment: 'git-branch', text: 'main' },
      { segment: 'worktree', text: 'wt' },
      { segment: 'time-running', text: '6s' },
      { segment: 'unread', text: '' },
    ])
  })

  it('maps the machine states to their display texts', () => {
    const cells = (status: LivebarRowData['status']) =>
      renderLivebarCells(row({ status }), ['agent-status'])[0].text
    expect(cells('idle')).toBe('idle')
    expect(cells('working')).toBe('working')
    expect(cells('needs-attention')).toBe('needs input')
  })

  it('renders the folder as the TAIL (parent/target — the sidebar display form)', () => {
    const cells = renderLivebarCells(row({ folder: '/home/adam/proj' }), ['folder'])
    expect(cells[0].text).toBe('adam/proj')
    // Windows snapshots record native backslash paths (#81) — same tail rule.
    const win = renderLivebarCells(row({ folder: 'C:\\dev\\umux' }), ['folder'])
    expect(win[0].text).toBe('dev\\umux')
  })

  it('produces EMPTY texts for blank cells (no folder, no git, no presence)', () => {
    const cells = renderLivebarCells(
      row({ folder: null, branch: null, worktree: null, agentType: null }),
      ['folder', 'git-branch', 'worktree', 'agent-type'],
    )
    expect(cells.map((c) => c.text)).toEqual(['', '', '', ''])
    // The cells still EXIST (the shape mirrors the Rust LivebarRow); the
    // panel and the menu are the ones that skip blank texts.
    expect(cells.map((c) => c.segment)).toEqual(['folder', 'git-branch', 'worktree', 'agent-type'])
  })

  it('renders the unread segment with no text — the flag rides the row', () => {
    const cells = renderLivebarCells(row({ unread: true }), ['unread'])
    expect(cells).toEqual([{ segment: 'unread', text: '' }])
  })

  it('drops unknown segment names (a stale config entry just drops)', () => {
    const cells = renderLivebarCells(row(), ['workspace', 'nope', 'tab'])
    expect(cells).toEqual([
      { segment: 'workspace', text: 'proj' },
      { segment: 'tab', text: 'Tab 1' },
    ])
  })

  it('renders time-running from EPOCH ms (now - detectedAt)', () => {
    // The two windows share only the wall clock — the segment must NOT use
    // performance-origin deltas.
    const cells = renderLivebarCells(row({ detectedAt: 1_000_000_000, now: 1_003_723_000 }), ['time-running'])
    expect(cells[0].text).toBe('1h 02m 03s')
    // A heartbeat push carries a fresh stamp; the same wall-clock math holds.
    const later = renderLivebarCells(row({ detectedAt: 1_000_000_000, now: 1_000_000_000 }), ['time-running'])
    expect(later[0].text).toBe('0s')
  })
})
