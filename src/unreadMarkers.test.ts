// unreadMarkers tests (v2.0.0 / #56, plan issue F1 — the plan's "Indicated
// tests").
//
// Tests BEHAVIOR through the module's pure API, not implementation details:
//   - a marker is SET when a panel enters needs-attention while NOT viewed;
//   - a marker clears ONLY by viewing (focus / activate / typing) — never by
//     the machine's own down-flip (the steadiness rule), never by presence,
//     and the model has no window-focus input at all (nothing to test there
//     by construction);
//   - `lastSignalAt` (decision 4's ordering key) records EVERY status
//     transition and every presence flip, never per output chunk;
//   - unreadVisible is the PRD conjunction: mark AND needs-attention AND not
//     viewed;
//   - mostRecentUnread picks #57's jump target: the newest signal;
//   - forgetPanel drops both records (PTY lifetime; maps describe only live
//     panels).
//
// Boundary NOT tested here: the WorkspaceShell plumbing (which signals
// reach the reducer) and the rendering of the ring/badge — covered by the
// shell suite and manual HITL.

import { describe, it, expect } from 'vitest'
import {
  initialUnreadMarkers,
  noteStatusTransition,
  notePresenceFlip,
  notePanelViewed,
  forgetPanel,
  isMarked,
  unreadVisible,
  markedPanelIds,
  mostRecentUnread,
  type UnreadMarkers,
} from './unreadMarkers'

const P = 'panel-1'
const Q = 'panel-2'

describe('initialUnreadMarkers', () => {
  it('starts with no marks and no signals (a restart starts clean)', () => {
    expect(initialUnreadMarkers()).toEqual({ marked: {}, lastSignalAt: {} })
  })
})

describe('noteStatusTransition', () => {
  it('marks a panel entering needs-attention while NOT viewed', () => {
    const next = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    expect(next.marked[P]).toBe(1000)
    expect(next.lastSignalAt[P]).toBe(1000)
    expect(isMarked(next, P)).toBe(true)
  })

  it('never marks a VIEWED panel entering needs-attention', () => {
    const next = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', true, 1000)
    expect(isMarked(next, P)).toBe(false)
    // The ordering key still records the transition.
    expect(next.lastSignalAt[P]).toBe(1000)
  })

  it('never marks transitions into working or idle', () => {
    let state = initialUnreadMarkers()
    state = noteStatusTransition(state, P, 'working', false, 100)
    state = noteStatusTransition(state, P, 'idle', false, 200)
    expect(isMarked(state, P)).toBe(false)
    // But both transitions landed in the ordering key.
    expect(state.lastSignalAt[P]).toBe(200)
  })

  it('re-signaling an already-marked panel keeps the ORIGINAL since (idempotent)', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    // The CLI waits again seconds later — the one marker stands.
    state = noteStatusTransition(state, P, 'needs-attention', false, 5000)
    expect(state.marked[P]).toBe(1000)
    expect(state.lastSignalAt[P]).toBe(5000)
  })

  // The plan's double-clearing bug class: the machine's own down-flip
  // (needs-attention -> working, the CLI resumed output) must NOT clear the
  // mark — a quietly waiting CLI's TUI repaints flip the machine every few
  // seconds and the ring would blink. Only VIEWING clears.
  it('keeps the mark through a machine down-flip (the steadiness rule)', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = noteStatusTransition(state, P, 'working', false, 2000)
    expect(isMarked(state, P)).toBe(true)
    // The RENDERED state hides while the machine is out of needs-attention…
    expect(unreadVisible(state, P, 'working', false)).toBe(false)
    // …and a fresh wait re-shows it without re-stamping the mark.
    state = noteStatusTransition(state, P, 'needs-attention', false, 3000)
    expect(unreadVisible(state, P, 'needs-attention', false)).toBe(true)
    expect(state.marked[P]).toBe(1000)
  })

  it('does not touch other panels', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = noteStatusTransition(state, Q, 'needs-attention', false, 2000)
    expect(state.marked).toEqual({ [P]: 1000, [Q]: 2000 })
  })
})

describe('notePresenceFlip', () => {
  it('updates the ordering key only — presence never marks', () => {
    const next = notePresenceFlip(initialUnreadMarkers(), P, 700)
    expect(isMarked(next, P)).toBe(false)
    expect(next.lastSignalAt[P]).toBe(700)
  })

  it('never clears an existing mark', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = notePresenceFlip(state, P, 2000)
    expect(isMarked(state, P)).toBe(true)
  })
})

describe('notePanelViewed', () => {
  it('clears the mark and keeps the ordering key', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = notePanelViewed(state, P)
    expect(isMarked(state, P)).toBe(false)
    expect(state.lastSignalAt[P]).toBe(1000)
  })

  it('is safe to call redundantly (the viewed panel is usually already clear)', () => {
    const clean = initialUnreadMarkers()
    expect(notePanelViewed(clean, P)).toBe(clean)
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    const cleared = notePanelViewed(state, P)
    expect(notePanelViewed(cleared, P)).toBe(cleared)
  })

  it('clears only the viewed panel', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = noteStatusTransition(state, Q, 'needs-attention', false, 2000)
    state = notePanelViewed(state, P)
    expect(markedPanelIds(state)).toEqual([Q])
  })
})

describe('forgetPanel', () => {
  it('drops both records when the panel closes', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = notePresenceFlip(state, P, 1500)
    state = forgetPanel(state, P)
    expect(state).toEqual({ marked: {}, lastSignalAt: {} })
  })

  it('keeps the other panels and is a no-op for an unknown id', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = noteStatusTransition(state, Q, 'working', false, 2000)
    const next = forgetPanel(state, Q)
    expect(next.marked[P]).toBe(1000)
    expect(next.lastSignalAt[P]).toBe(1000)
    expect(forgetPanel(next, 'nope')).toBe(next)
  })
})

describe('unreadVisible', () => {
  it('renders only on the full conjunction: mark AND needs-attention AND not viewed', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    expect(unreadVisible(state, P, 'needs-attention', false)).toBe(true)
    // Machine fell back to idle (the agent exited) — nothing renders…
    expect(unreadVisible(state, P, 'idle', false)).toBe(false)
    // …though the mark itself survives until the user actually looks.
    expect(isMarked(state, P)).toBe(true)
    // Currently viewed — nothing renders.
    expect(unreadVisible(state, P, 'needs-attention', true)).toBe(false)
    // No machine yet (status absent reads as idle) — nothing renders.
    expect(unreadVisible(state, P, undefined, false)).toBe(false)
    // An unmarked panel in needs-attention — nothing renders.
    expect(unreadVisible(state, Q, 'needs-attention', false)).toBe(false)
  })
})

describe('mostRecentUnread', () => {
  it('returns null when nothing is marked', () => {
    expect(mostRecentUnread(initialUnreadMarkers())).toBeNull()
  })

  it('returns the single marked panel', () => {
    const state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    expect(mostRecentUnread(state)).toBe(P)
  })

  it('targets the panel with the NEWEST signal (#57)', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = noteStatusTransition(state, Q, 'needs-attention', false, 2000)
    expect(mostRecentUnread(state)).toBe(Q)
    // A later transition on the OLDER mark takes the lead (decision 4's key
    // is lastSignalAt, not the mark's since).
    state = noteStatusTransition(state, P, 'needs-attention', false, 3000)
    expect(mostRecentUnread(state)).toBe(P)
  })

  it('orders a panel with no recorded signal by its mark time', () => {
    // A mark whose lastSignalAt entry is missing (a hand-merged state) falls
    // back to the mark's own `since`: P's fallback 1000 beats Q's signal 900.
    const partial: UnreadMarkers = { marked: { [P]: 1000 }, lastSignalAt: {} }
    const withQ = noteStatusTransition(partial, Q, 'needs-attention', false, 900)
    expect(mostRecentUnread(withQ)).toBe(P)
  })

  it('breaks a tie on the later-recorded mark', () => {
    let state = noteStatusTransition(initialUnreadMarkers(), P, 'needs-attention', false, 1000)
    state = noteStatusTransition(state, Q, 'needs-attention', false, 1000)
    // The same instant: Object key order decides deterministically — the
    // later-inserted Q wins (the >= comparison keeps scanning).
    expect(mostRecentUnread(state)).toBe(Q)
  })
})
