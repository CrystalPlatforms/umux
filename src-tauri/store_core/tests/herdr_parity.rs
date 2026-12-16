//! Parity suite for the herdr import (v2.1.0, #65).
//!
//! The TypeScript importer (src/herdrImport.ts, plan F4) and this Rust twin
//! share the fixtures (src/fixtures/herdr-session.json + herdr-parity-live.json)
//! and the committed golden (herdr-plan-golden.json): both suites compare
//! their parse output / preview tree against it, so drift between the two
//! importers breaks one of them BEFORE a release — the cmux parity pattern
//! (cmux_parity.rs ↔ cmuxParity.test.ts), mirrored.
//!
//! Assumptions encoded here (state-before-RED):
//! - The golden's `plan` is the parse output with BOTH opt-in extras OFF
//!   (the default — the matrix itself is unit-tested on both sides), in the
//!   shared plan shape (cmux's, TS field names, explicit nulls). The Rust
//!   parse must serialize to the SAME JSON, including source ids
//!   (`herdr-<raw index>`).
//! - The golden's `preview` is the collision-resolved tree against
//!   herdr-parity-live.json (which carries "Alpha" on purpose — the import
//!   lands "Alpha from herdr"): groups first (none here — herdr's format has
//!   no groups), then flat workspaces. Names, order, tab counts and the
//!   ` from herdr` suffix must match EXACTLY; generated node ids never enter
//!   the comparison.
//! - NOT covered here: the CLI surface (cli/tests/cli.rs), the opt-in extras
//!   matrix and error-message unit cases (herdr_import module tests), the
//!   Windows refusal (HITL / the cfg-gated CLI test).

use std::path::PathBuf;

use serde_json::Value;
use store_core::cmux_import::{build_import_preview, build_preview_tree};
use store_core::herdr_import::{apply_herdr_import_plan, parse_herdr_sources, HerdrImportOpts};
use store_core::workspace_store::WorkspaceData;

fn fixture(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../src/fixtures")
        .join(name);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("missing fixture {}: {e}", path.display()))
}

/// The live seed, in the persisted store shape.
fn live_data() -> WorkspaceData {
    serde_json::from_str(&fixture("herdr-parity-live.json")).expect("live fixture parses")
}

#[test]
fn parse_matches_the_reference_plan_on_the_shared_fixture() {
    let session = fixture("herdr-session.json");
    let golden: Value = serde_json::from_str(&fixture("herdr-plan-golden.json")).unwrap();

    let plan = parse_herdr_sources(Some(&session), HerdrImportOpts::default())
        .expect("the shared fixture is well-formed");

    let rust_plan: Value = serde_json::to_value(&plan).unwrap();
    assert_eq!(
        &rust_plan,
        golden.get("plan").expect("golden carries the plan"),
        "Rust parse output diverged from the golden (the TS twin re-verifies it too)"
    );
}

#[test]
fn preview_matches_the_reference_tree_on_the_shared_fixture() {
    let session = fixture("herdr-session.json");
    let golden: Value = serde_json::from_str(&fixture("herdr-plan-golden.json")).unwrap();

    let plan = parse_herdr_sources(Some(&session), HerdrImportOpts::default()).unwrap();
    let live = live_data();
    // Node ids must be UNIQUE — the tree ops locate nodes by id. A constant
    // would make every imported node collide.
    let mut seq = 0u32;
    let planned = apply_herdr_import_plan(&live, &plan, &mut move || {
        seq += 1;
        format!("gen-{seq}")
    });
    let preview = build_import_preview(&live, &planned);
    let tree = build_preview_tree(&preview);

    let rust_tree = serde_json::to_value(&tree).unwrap();
    assert_eq!(
        &rust_tree,
        golden.get("preview").expect("golden carries the preview tree"),
        "Rust import result diverged from the golden (names, order, suffixes or tab counts)"
    );
}
