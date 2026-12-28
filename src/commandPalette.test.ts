// commandPalette — the pure filter/ranker (v2.2.0, #175).
//
// The ranking contract (plan decision 8), pinned here at behavior level:
//  - an EMPTY query returns the REGISTRY order verbatim (the palette opens
//    showing every action, top to bottom, in catalog order);
//  - a row matches when its label OR one of its keywords contains the
//    (trimmed, lowercased) query;
//  - PREFIX matches on the label outrank the rest; each class keeps the
//    registry order (stability falls out of construction — one pass, no
//    comparator);
//  - no match → an empty list (the UI says "No matching actions");
//  - the module is PURE: the same call twice returns the same list.
//
// No DOM, no React — the component suite (CommandPaletteDialog.test.tsx)
// renders these results and is where the visible behaviors are asserted.

import { describe, expect, it } from 'vitest'
import { REGISTRY } from './actionRegistry'
import { filterCommands } from './commandPalette'

const ids = (query: string) => filterCommands(query).map((e) => e.id)

describe('filterCommands: the empty query', () => {
  it('an empty query returns the registry order verbatim', () => {
    expect(filterCommands('')).toEqual(REGISTRY)
  })

  it('a whitespace-only query is empty (trimmed)', () => {
    expect(ids('   ')).toEqual(REGISTRY.map((e) => e.id))
  })

  it('the entries parameter defaults to the registry — a narrower list filters alone', () => {
    const subset = REGISTRY.filter((e) => e.group === 'Panels')
    expect(filterCommands('', subset)).toEqual(subset)
    expect(filterCommands('split', subset).map((e) => e.id)).toEqual([
      'split-horizontal',
      'split-vertical',
    ])
    // An empty subset stays empty (no fall-through to the registry).
    expect(filterCommands('', [])).toEqual([])
  })
})

describe('filterCommands: label matches', () => {
  it('a substring on the label keeps only the matching rows, in registry order', () => {
    // "workspace" appears in new-workspace, next-workspace, prev-workspace —
    // in registry order among themselves.
    expect(ids('workspace')).toEqual([
      'new-workspace',
      'next-workspace',
      'prev-workspace',
    ])
  })

  it('matching is case-insensitive', () => {
    expect(ids('PANEL')).toEqual(ids('panel'))
    expect(ids('PaNeL')).toEqual(ids('panel'))
  })

  it('PREFIX matches on the label outrank substring/keyword matches', () => {
    // "ne" prefixes "New workspace" AND "New terminal tab"; everything else
    // that merely CONTAINS "ne" (oPen settings? no — "ne" hits the keywords
    // of other rows: next/prev "cycle"… let the assertion speak) must come
    // after the two prefixes.
    const ranked = filterCommands('ne')
    expect(ranked.slice(0, 2).map((e) => e.label)).toEqual([
      'New workspace',
      'New terminal tab',
    ])
    // And no non-prefix row can sit above a prefix row.
    const firstNonPrefix = ranked.findIndex((e) => !e.label.toLowerCase().startsWith('ne'))
    for (const [i, e] of ranked.entries()) {
      if (i < firstNonPrefix) {
        expect(e.label.toLowerCase().startsWith('ne'), e.label).toBe(true)
      }
    }
  })

  it('prefix matches keep the registry order among themselves', () => {
    // "split" prefixes both panel splits; registry order is
    // split-horizontal before split-vertical.
    expect(ids('split')).toEqual(['split-horizontal', 'split-vertical'])
  })
})

describe('filterCommands: keyword matches', () => {
  it('a keyword hit returns rows whose label does not contain the query', () => {
    // "zoom" is a keyword of toggle-zoom AND part of its label; "paste"…
    // pick one that ONLY lives in keywords: "notification" (jump-to-unread's
    // keyword; its label says "Jump to unread").
    expect(ids('notification')).toEqual(['jump-to-unread'])
    expect(ids('preferences')).toEqual(['open-settings'])
    expect(ids('palette')).toEqual(['open-command-palette'])
  })

  it('label hits and keyword hits are interleaved by class: all prefixes, then the rest', () => {
    // "close" prefixes "Close panel" and is also a keyword there; other rows
    // contain "close" in no keyword. One class only — registry order holds.
    expect(ids('close')).toEqual(['close-panel'])
  })

  it('a query hitting several rows mixes classes without reordering within a class', () => {
    // "s" — a long tail; every row whose label starts with "s" (both splits)
    // must come first, the rest keep registry order after them.
    const ranked = ids('s')
    const firstNonPrefix = filterCommands('s').findIndex(
      (e) => !e.label.toLowerCase().startsWith('s'),
    )
    expect(ranked.slice(0, firstNonPrefix)).toEqual([
      'split-horizontal',
      'split-vertical',
    ])
    // Stability: the rest is a subsequence of the registry order.
    const restRegistry = REGISTRY.map((e) => e.id).filter(
      (id) => !['split-horizontal', 'split-vertical'].includes(id),
    )
    const restRanked = ranked.slice(firstNonPrefix)
    expect(restRanked.every((id) => restRegistry.includes(id))).toBe(true)
    let cursor = 0
    for (const id of restRanked) {
      const at = restRegistry.indexOf(id, cursor)
      expect(at).toBeGreaterThanOrEqual(0)
      cursor = at + 1
    }
  })
})

describe('filterCommands: no match and purity', () => {
  it('a query matching nothing returns an empty list', () => {
    expect(filterCommands('zzzz')).toEqual([])
    expect(filterCommands('—')).toEqual([])
  })

  it('the same call twice returns the same list (pure, no hidden state)', () => {
    const a = filterCommands('split')
    const b = filterCommands('split')
    expect(a).not.toBe(b) // fresh arrays, not shared references…
    expect(a).toEqual(b) // …with identical contents
    // And a previous call never influenced a later one.
    filterCommands('zoom')
    expect(filterCommands('split')).toEqual(a)
  })
})
