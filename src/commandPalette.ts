// commandPalette — the pure filter/ranker behind the command palette
// (v2.2.0, issue #175; story #58).
//
// Pure module: a query + registry entries in, ranked entries out. No DOM,
// no React, no hidden state — the same call twice returns the same list
// (the ranking's stability is pinned by tests).
//
// Ranking (plan decision 8): an empty query returns the REGISTRY order
// verbatim; otherwise a row matches when its label or one of its keywords
// CONTAINS the query, and PREFIX matches on the label outrank the rest —
// each class keeps the registry order (a single pass, so stability falls
// out of construction, not of a comparator). No fuzzy library: ~30 lines
// of scoring did not justify a new dependency.

import { REGISTRY, type ActionDef } from './actionRegistry'

export function filterCommands(
  query: string,
  entries: ReadonlyArray<ActionDef> = REGISTRY,
): ActionDef[] {
  const q = query.trim().toLowerCase()
  if (q === '') return [...entries]
  const prefix: ActionDef[] = []
  const rest: ActionDef[] = []
  for (const entry of entries) {
    const label = entry.label.toLowerCase()
    if (label.startsWith(q)) {
      prefix.push(entry)
    } else if (label.includes(q) || entry.keywords.some((k) => k.includes(q))) {
      rest.push(entry)
    }
  }
  return [...prefix, ...rest]
}
