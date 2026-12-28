// herdrParity — the TS half of the shared-fixture parity suite (v2.1.0, #65).
//
// The Rust importer (store_core/src/herdr_import.rs) is the SECOND
// implementation; per the cmux precedent (#63) neither implementation is
// refactored into the other — parity is ENFORCED here instead. Both sides
// process the SAME fixtures (herdr-session.json against the live seed
// herdr-parity-live.json) and must reproduce the SAME committed golden
// (herdr-plan-golden.json): the parse plan verbatim, and the
// collision-resolved preview tree. `cargo test -p store_core --test
// herdr_parity` runs the Rust twin — drift on either side breaks its own
// suite before a release ships.
//
// Assumptions encoded:
// - The golden's `plan` is parseHerdrSources' output with BOTH opt-in extras
//   OFF (the default — the matrix itself is unit-tested in herdrImport.test.ts
//   ↔ herdr_import.rs), in the shared cmux plan shape, JSON-exact (source ids
//   `herdr-<raw index>`, ` from herdr`-free titles, camelCase fields).
// - The golden's `preview` is the collision-resolved tree against
//   herdr-parity-live.json (which carries "Alpha" on purpose — the import
//   lands "Alpha from herdr"): groups first (none — herdr has no groups),
//   then flat workspaces in source order. Names, order, tab counts and the
//   suffix must match EXACTLY; generated node ids never enter the comparison.
// - The preview applies through the herdr apply wrapper (the `from herdr`
//   suffix) — the SAME one computation Apply would land.

import { describe, expect, it } from 'vitest'
import { applyHerdrImportPlan, parseHerdrSources } from './herdrImport'
import { buildImportPreview, buildImportPreviewTree } from './importWizard'
import type { WorkspaceState } from './workspaces'
import sessionFixture from './fixtures/herdr-session.json'
import liveFixture from './fixtures/herdr-parity-live.json'
import golden from './fixtures/herdr-plan-golden.json'

const plan = parseHerdrSources(JSON.stringify(sessionFixture))

const live = {
  ...(liveFixture as unknown as Pick<
    WorkspaceState,
    'workspaces' | 'groups' | 'order'
  >),
  activeId: null,
  openIds: [],
  activeTabId: {},
  activePanelId: {},
  zoomedPanelId: {},
} as WorkspaceState

describe('herdr import parity (#65)', () => {
  it('the TypeScript plan matches the committed golden', () => {
    expect(plan).toEqual(golden.plan)
  })

  it('the TypeScript import result matches the committed golden tree', () => {
    const preview = buildImportPreview(live, plan, applyHerdrImportPlan)
    expect(buildImportPreviewTree(preview)).toEqual(golden.preview)
  })
})
