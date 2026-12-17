// livebarConfig tests (v2.0.0 / #177–#184, plan issue F7 — the plan's
// "Indicated tests").
//
// The configurator's reorder model is the UI twin of the Rust CLI's
// `umux settings set livebar-segments` — both must refuse the same things:
//   - move: only real in-bounds moves;
//   - add: only pool names, never duplicates (the row carries no repeats);
//   - remove: only names on the row, never the LAST segment (the header-less
//     row needs at least one segment — F7's AC).
//
// Boundary NOT tested here: persistence (settings store both sides) and the
// drag&drop DOM.

import { describe, it, expect } from 'vitest'
import {
  livebarSegmentLabel,
  moveLivebarSegment,
  addLivebarSegment,
  removeLivebarSegment,
} from './livebarConfig'
import { LIVEBAR_SEGMENTS } from './settings'

const DEFAULT = ['agent-status', 'workspace', 'folder']

describe('livebarSegmentLabel', () => {
  it('maps every pool key to its display name', () => {
    expect(livebarSegmentLabel('agent-status')).toBe('Agent status')
    expect(livebarSegmentLabel('workspace')).toBe('Workspace')
    expect(livebarSegmentLabel('folder')).toBe('Folder')
    expect(livebarSegmentLabel('tab')).toBe('Tab')
    expect(livebarSegmentLabel('agent-type')).toBe('Agent type')
    expect(livebarSegmentLabel('git-branch')).toBe('Git branch')
    expect(livebarSegmentLabel('worktree')).toBe('Worktree')
    expect(livebarSegmentLabel('time-running')).toBe('Time running')
    expect(livebarSegmentLabel('unread')).toBe('Unread')
  })

  it('covers the whole pool (no key renders as raw kebab-case in the UI)', () => {
    for (const segment of LIVEBAR_SEGMENTS) {
      expect(livebarSegmentLabel(segment)).not.toBe(segment)
    }
  })

  it('falls back to the key itself for an unknown segment (a stale entry stays visible)', () => {
    expect(livebarSegmentLabel('nope')).toBe('nope')
  })
})

describe('moveLivebarSegment', () => {
  it('moves a segment to the requested slot', () => {
    expect(moveLivebarSegment(DEFAULT, 2, 0)).toEqual(['folder', 'agent-status', 'workspace'])
    expect(moveLivebarSegment(DEFAULT, 0, 2)).toEqual(['workspace', 'folder', 'agent-status'])
    expect(moveLivebarSegment(DEFAULT, 0, 1)).toEqual(['workspace', 'agent-status', 'folder'])
  })

  it('does not mutate the input list', () => {
    const list = [...DEFAULT]
    moveLivebarSegment(list, 0, 2)
    expect(list).toEqual(DEFAULT)
  })

  it('refuses out-of-bounds indexes', () => {
    expect(moveLivebarSegment(DEFAULT, -1, 1)).toBeNull()
    expect(moveLivebarSegment(DEFAULT, 3, 1)).toBeNull()
    expect(moveLivebarSegment(DEFAULT, 1, -1)).toBeNull()
    expect(moveLivebarSegment(DEFAULT, 1, 3)).toBeNull()
  })

  it('refuses a same-slot move (null — the caller keeps the current list)', () => {
    expect(moveLivebarSegment(DEFAULT, 1, 1)).toBeNull()
  })
})

describe('addLivebarSegment', () => {
  it('appends a pool segment to the row', () => {
    expect(addLivebarSegment(DEFAULT, 'tab')).toEqual([...DEFAULT, 'tab'])
  })

  it('refuses a name outside the 9-segment pool', () => {
    expect(addLivebarSegment(DEFAULT, 'nope')).toBeNull()
  })

  it('refuses a duplicate (the row carries no repeats)', () => {
    expect(addLivebarSegment(DEFAULT, 'workspace')).toBeNull()
  })
})

describe('removeLivebarSegment', () => {
  it('removes a segment from the row', () => {
    expect(removeLivebarSegment(DEFAULT, 'workspace')).toEqual(['agent-status', 'folder'])
  })

  it('refuses a name not on the row', () => {
    expect(removeLivebarSegment(DEFAULT, 'tab')).toBeNull()
    expect(removeLivebarSegment(DEFAULT, 'nope')).toBeNull()
  })

  it('refuses removing the LAST segment (the row needs at least one)', () => {
    expect(removeLivebarSegment(['unread'], 'unread')).toBeNull()
  })
})
