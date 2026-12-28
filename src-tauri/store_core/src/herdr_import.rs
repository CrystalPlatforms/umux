//! herdr_import — the herdr importer's Rust twin (v2.1.0, #65 / deep
//! module #22), mirroring [`crate::cmux_import`] ("same interface": parse →
//! plan → apply, the plan/apply/preview machinery literally SHARED — herdr's
//! plan reuses the cmux plan shape; herdr's format has no groups, so groups
//! simply come back empty).
//!
//! PURE, like the cmux twin: the session store arrives as a STRING (`None` =
//! absent → an empty plan, a no-op apply), nothing here touches I/O, and a
//! malformed PRESENT file yields `Err` with a message naming herdr — before
//! any state exists to touch. Per-entry damage is tolerated (a workspace
//! without a name, a junk entry, an extra referencing an unknown workspace —
//! skipped), per-file damage is not.
//!
//! Semantics (the unofficial format is pinned by the committed fixture,
//! `src/fixtures/herdr-session.json` — SYNTHETIC, see its `_note`; a real
//! capture re-cuts fixture + golden together, never one side alone):
//! - each herdr workspace becomes one umux workspace, in source order;
//! - ONE umux tab per herdr PANE (a tab without a `panes` array is its own
//!   single pane — the tmux-style window), named from the pane's title, the
//!   tab's title as the fallback, positional "Tab N" when everything is
//!   blank; the pane's `cwd` onto the panel (the tab's `cwd`, then the
//!   workspace's cwd on the FIRST tab, as the apply-time fallbacks);
//! - a workspace with no (readable) tabs imports as one unnamed tab carrying
//!   the workspace's cwd — the cmux no-panels precedent;
//! - colors land on the nearest fixed palette entry through the SAME frozen
//!   mapping as cmux (plan decision 5 — the import-time contract does not
//!   move; custom colors are a UI feature, #140);
//! - the two opt-in extras (plan decision 3) are PARSE-TIME flags on
//!   [`HerdrImportOpts`]: with a flag on, each matching `worktrees` /
//!   `agentSessions` entry adds ONE more named TAB — with its recorded path
//!   as the working directory — to the imported workspace the entry names
//!   (its `workspace` field; entries referencing an unknown workspace are
//!   skipped). They import as LAYOUT ONLY: nothing is spawned, no Storestation
//!   session is created, agent sessions are just tab definitions;
//! - collisions resolve through the shared, suffix-parameterized
//!   `unique_name`: `X` → `X from herdr` → `X from herdr 2` (story #64,
//!   numbered, never overwriting).

use serde_json::Value;

use crate::cmux_import::{
    apply_import_plan_with_suffix, map_cmux_color, non_empty, parse_json_file, trimmed,
    CmuxImportPlan, CmuxImportTab, CmuxImportWorkspace,
};
use crate::workspace_store::WorkspaceData;

/// The parse-time opt-in flags (plan decision 3). Both default OFF — the
/// base import is workspaces, tabs, panes and directories only.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct HerdrImportOpts {
    /// Add one tab per matching `worktrees` entry (worktree checkouts).
    pub worktree_checkouts: bool,
    /// Add one tab per matching `agentSessions` entry (agent sessions).
    pub agent_sessions: bool,
}

/// Parse herdr's saved session store (as a string; `None` = file absent)
/// into an import plan. Errors name herdr, mirroring the cmux messages —
/// per-FILE damage only; damaged entries are skipped.
pub fn parse_herdr_sources(
    session_json: Option<&str>,
    opts: HerdrImportOpts,
) -> Result<CmuxImportPlan, String> {
    let session = parse_json_file(session_json, "herdr session store")?;

    let mut workspaces: Vec<CmuxImportWorkspace> = Vec::new();
    if let Some(ref session) = session {
        let obj = session.as_object().ok_or(
            "herdr session store is malformed: expected an object at the top level",
        )?;
        let raw_workspaces = obj.get("workspaces");
        if let Some(w) = raw_workspaces {
            if !w.is_null() && !w.is_array() {
                return Err(
                    "herdr session store is malformed: \"workspaces\" must be an array".into(),
                );
            }
        }
        for (i, raw) in raw_workspaces.and_then(Value::as_array).into_iter().flatten().enumerate() {
            let Some(w) = raw.as_object() else { continue };
            let Some(name) = non_empty(w.get("name").and_then(Value::as_str)) else {
                continue;
            };
            let cwd = w.get("cwd").and_then(Value::as_str).map(String::from);
            let tabs = parse_workspace_tabs(w, cwd.as_deref());
            workspaces.push(CmuxImportWorkspace {
                // Source-position id, cmux's `session-{i}` precedent — the
                // raw index, damaged entries included.
                id: format!("herdr-{i}"),
                title: name,
                cwd,
                tabs,
                color: map_cmux_color(w.get("color").and_then(Value::as_str)),
            });
        }
    }

    // The opt-in extras (parse-time flags): layout-only tabs appended AFTER
    // the workspace's pane tabs, worktrees before agent sessions.
    if let Some(obj) = session.as_ref().and_then(Value::as_object) {
        if opts.worktree_checkouts {
            append_extra_tabs(
                &mut workspaces,
                obj.get("worktrees").and_then(Value::as_array),
                |rec| {
                    let path = non_empty(rec.get("path").and_then(Value::as_str))?;
                    // A branch names the tab; a bare checkout falls back to
                    // its path — always named, per plan decision 3.
                    let name = non_empty(rec.get("branch").and_then(Value::as_str))
                        .unwrap_or_else(|| path.clone());
                    Some((name, Some(path)))
                },
            );
        }
        if opts.agent_sessions {
            append_extra_tabs(
                &mut workspaces,
                obj.get("agentSessions").and_then(Value::as_array),
                |rec| {
                    // Title first, the agent CLI as the fallback; an entry
                    // with neither is skipped (the extras import as NAMED
                    // tabs, per plan decision 3).
                    let name = non_empty(rec.get("title").and_then(Value::as_str))
                        .or_else(|| non_empty(rec.get("cli").and_then(Value::as_str)))?;
                    let cwd = rec.get("cwd").and_then(Value::as_str).map(String::from);
                    Some((name, cwd))
                },
            );
        }
    }

    Ok(CmuxImportPlan { workspaces, groups: Vec::new() })
}

/// One workspace's tabs: one entry per PANE, flattened in source order.
fn parse_workspace_tabs(
    w: &serde_json::Map<String, Value>,
    cwd: Option<&str>,
) -> Vec<CmuxImportTab> {
    let raw_tabs = w.get("tabs").and_then(Value::as_array);
    let mut tabs: Vec<CmuxImportTab> = Vec::new();
    if let Some(list) = raw_tabs.filter(|t| !t.is_empty()) {
        for tab in list {
            let Some(t) = tab.as_object() else { continue };
            let tab_title = t.get("title").and_then(Value::as_str).and_then(trimmed);
            let tab_cwd = t.get("cwd").and_then(Value::as_str).map(String::from);
            match t.get("panes").and_then(Value::as_array).filter(|p| !p.is_empty()) {
                Some(panes) => {
                    for pane in panes {
                        let p = pane.as_object();
                        tabs.push(CmuxImportTab {
                            name: p.and_then(|r| r.get("title").and_then(Value::as_str))
                                .and_then(trimmed)
                                .or_else(|| tab_title.clone()),
                            directory: p.and_then(|r| r.get("cwd").and_then(Value::as_str))
                                .map(String::from)
                                .or_else(|| tab_cwd.clone()),
                        });
                    }
                }
                // No panes array: the tab IS the pane (the tmux-style
                // window). An explicit empty `panes` is a damaged entry —
                // contributes nothing.
                None => tabs.push(CmuxImportTab {
                    name: tab_title.clone(),
                    directory: tab_cwd.clone(),
                }),
            }
        }
    }
    // A workspace whose tabs flattened to nothing (no array, all damaged)
    // imports as one unnamed tab carrying the workspace's cwd — the cmux
    // no-panels precedent.
    if tabs.is_empty() {
        tabs.push(CmuxImportTab { name: None, directory: cwd.map(String::from) });
    }
    tabs
}

/// Append the opt-in extras as additional named tabs. `extra` is a MAP from
/// an entry record to its (name, directory); entries referencing an unknown
/// workspace (or without a `workspace` field at all) are skipped —
/// per-entry damage tolerance, never a guess at a target.
fn append_extra_tabs(
    workspaces: &mut [CmuxImportWorkspace],
    entries: Option<&Vec<Value>>,
    extra: impl Fn(&serde_json::Map<String, Value>) -> Option<(String, Option<String>)>,
) {
    for raw in entries.into_iter().flatten() {
        let Some(rec) = raw.as_object() else { continue };
        let Some(target) = rec.get("workspace").and_then(Value::as_str) else { continue };
        let Some((name, directory)) = extra(rec) else { continue };
        if let Some(ws) = workspaces.iter_mut().find(|w| w.title == target) {
            ws.tabs.push(CmuxImportTab { name: Some(name), directory });
        }
    }
}

/// Apply a herdr plan to a store state: the shared apply machinery with the
/// herdr collision suffix (`X from herdr`, then `X from herdr 2`, …).
/// Returns a NEW state; nothing here touches I/O.
pub fn apply_herdr_import_plan(
    data: &WorkspaceData,
    plan: &CmuxImportPlan,
    gen_id: &mut dyn FnMut() -> String,
) -> WorkspaceData {
    apply_import_plan_with_suffix(data, plan, "from herdr", gen_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::cmux_import::apply_import_plan;
    use crate::workspace_store::Workspace;

    /// Deterministic id sequence for apply tests.
    fn seq_ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("gen-{n}")
        }
    }

    // T-H1 (absent source is NORMAL — `None` yields an empty plan, and an
    // empty-plan apply is a no-op):
    #[test]
    fn absent_source_yields_an_empty_plan_and_a_no_op_apply() {
        let plan = parse_herdr_sources(None, HerdrImportOpts::default()).unwrap();
        assert!(plan.workspaces.is_empty());
        assert!(plan.groups.is_empty());
        let data = WorkspaceData::default();
        let out = apply_herdr_import_plan(&data, &plan, &mut seq_ids());
        assert_eq!(out, data);
    }

    // T-H2 (per-file damage: a PRESENT but invalid store errors, naming
    // herdr — before any state exists):
    #[test]
    fn malformed_source_names_herdr() {
        let err = parse_herdr_sources(Some("{ not json"), HerdrImportOpts::default()).unwrap_err();
        assert!(err.contains("herdr"), "{err}");
        assert!(err.contains("not valid JSON"), "{err}");
    }

    // T-H3 (per-file damage: wrong top-level shape):
    #[test]
    fn non_object_store_names_herdr() {
        let err = parse_herdr_sources(Some("[]"), HerdrImportOpts::default()).unwrap_err();
        assert_eq!(
            err,
            "herdr session store is malformed: expected an object at the top level"
        );
    }

    // T-H4 (per-file damage: "workspaces" of the wrong shape):
    #[test]
    fn non_array_workspaces_error() {
        let err =
            parse_herdr_sources(Some(r#"{"workspaces": 5}"#), HerdrImportOpts::default())
                .unwrap_err();
        assert_eq!(
            err,
            "herdr session store is malformed: \"workspaces\" must be an array"
        );
    }

    // T-H5 (happy path: one tab per pane, directories carried, the tab's
    // title as the pane's name fallback, a paneless tab as its own pane,
    // no-tabs workspace as one unnamed tab, colors onto the palette):
    #[test]
    fn happy_path_parses_panes_tabs_directories_and_colors() {
        let session = r##"{
            "version": 1,
            "workspaces": [
                {
                    "name": "Alpha", "cwd": "~/work/alpha", "color": "#e14f3f",
                    "tabs": [
                        {"title": "dev", "panes": [
                            {"title": "shell", "cwd": "~/work/alpha"},
                            {"cwd": "~/work/alpha/server"}
                        ]},
                        {"title": "logs", "cwd": "/var/log/alpha"}
                    ]
                },
                {"name": "Beta", "cwd": "~/work/beta", "color": "#4ade80"},
                {"name": "Gamma", "cwd": "~/work/gamma", "color": "junk"}
            ]
        }"##;
        let plan = parse_herdr_sources(Some(session), HerdrImportOpts::default()).unwrap();

        assert_eq!(plan.workspaces.len(), 3);
        assert!(plan.groups.is_empty(), "herdr has no groups — the plan's groups stay empty");

        let alpha = &plan.workspaces[0];
        assert_eq!(alpha.id, "herdr-0");
        assert_eq!(alpha.title, "Alpha");
        assert_eq!(alpha.cwd.as_deref(), Some("~/work/alpha"));
        // Off-palette red → the nearest palette entry (the frozen mapping).
        assert_eq!(alpha.color.as_deref(), Some("#ef4444"));
        assert_eq!(alpha.tabs.len(), 3);
        assert_eq!(alpha.tabs[0].name.as_deref(), Some("shell"));
        assert_eq!(alpha.tabs[0].directory.as_deref(), Some("~/work/alpha"));
        // A blank pane title falls back to the tab's title…
        assert_eq!(alpha.tabs[1].name.as_deref(), Some("dev"));
        assert_eq!(alpha.tabs[1].directory.as_deref(), Some("~/work/alpha/server"));
        // …and a tab with no panes IS its own pane.
        assert_eq!(alpha.tabs[2].name.as_deref(), Some("logs"));
        assert_eq!(alpha.tabs[2].directory.as_deref(), Some("/var/log/alpha"));

        // No tabs array → one unnamed tab carrying the workspace's cwd.
        let beta = &plan.workspaces[1];
        assert_eq!(beta.tabs.len(), 1);
        assert_eq!(beta.tabs[0].name, None);
        assert_eq!(beta.tabs[0].directory.as_deref(), Some("~/work/beta"));
        // An exact palette hex passes through; junk imports colorless.
        assert_eq!(beta.color.as_deref(), Some("#4ade80"));
        assert_eq!(plan.workspaces[2].color, None);
    }

    // T-H6 (per-entry damage is tolerated: junk entries skipped; an
    // all-tabs-damaged workspace falls back to one unnamed tab):
    #[test]
    fn damaged_entries_are_skipped() {
        let session = r##"{"workspaces": [
            {"cwd": "~/no-name"},
            {"name": "Hollow", "tabs": [{"panes": []}, 5]},
            7,
            {"name": "Explicit", "tabs": []}
        ]}"##;
        let plan = parse_herdr_sources(Some(session), HerdrImportOpts::default()).unwrap();

        // The unnamed workspace is skipped; "Hollow" (every tab damaged)
        // and "Explicit" (empty tabs) each fall back to one unnamed tab.
        assert_eq!(plan.workspaces.len(), 2);
        assert_eq!(plan.workspaces[0].id, "herdr-1", "the raw index, damage included");
        assert_eq!(plan.workspaces[0].title, "Hollow");
        assert_eq!(plan.workspaces[0].tabs.len(), 1);
        assert_eq!(plan.workspaces[0].tabs[0].name, None);
        assert_eq!(plan.workspaces[1].title, "Explicit");
        assert_eq!(plan.workspaces[1].tabs.len(), 1);
    }

    // T-H7 (the opt-in extras matrix: off/off, on/off, off/on, on/on —
    // each flag adds ITS tabs only, to the workspaces the entries name):
    #[test]
    fn opt_in_extras_follow_the_four_way_matrix() {
        let session = r##"{
            "workspaces": [{"name": "Alpha", "cwd": "~/work/alpha", "tabs": [
                {"panes": [{"title": "shell", "cwd": "~/work/alpha"}]}
            ]}],
            "worktrees": [
                {"workspace": "Alpha", "branch": "feature/extract", "path": "~/work/alpha-feature"},
                {"workspace": "Nope", "branch": "main", "path": "~/work/orphan"}
            ],
            "agentSessions": [
                {"workspace": "Alpha", "cli": "claude", "title": "Claude", "cwd": "~/work/alpha"},
                {"workspace": "Alpha", "cli": "codex", "title": "", "cwd": ""}
            ]
        }"##;
        let parse = |opts| parse_herdr_sources(Some(session), opts).unwrap();

        // off/off: no extra tabs anywhere.
        let plan = parse(HerdrImportOpts::default());
        assert_eq!(plan.workspaces[0].tabs.len(), 1);

        // on/off: only the worktree tab (the unmatched entry is skipped).
        let plan = parse(HerdrImportOpts { worktree_checkouts: true, agent_sessions: false });
        let alpha = &plan.workspaces[0];
        assert_eq!(alpha.tabs.len(), 2);
        assert_eq!(alpha.tabs[1].name.as_deref(), Some("feature/extract"));
        assert_eq!(alpha.tabs[1].directory.as_deref(), Some("~/work/alpha-feature"));

        // off/on: only the agent-session tabs (the blank-title entry falls
        // back to its cli name).
        let plan = parse(HerdrImportOpts { worktree_checkouts: false, agent_sessions: true });
        let alpha = &plan.workspaces[0];
        assert_eq!(alpha.tabs.len(), 3);
        assert_eq!(alpha.tabs[1].name.as_deref(), Some("Claude"));
        assert_eq!(alpha.tabs[2].name.as_deref(), Some("codex"));
        // The parse keeps a blank directory verbatim (the cmux contract);
        // apply's empty-filter drops it before a panel record is made.
        assert_eq!(alpha.tabs[2].directory.as_deref(), Some(""));

        // on/on: worktrees land first, then agent sessions.
        let plan = parse(HerdrImportOpts { worktree_checkouts: true, agent_sessions: true });
        let names: Vec<_> = plan.workspaces[0]
            .tabs
            .iter()
            .map(|t| t.name.clone().unwrap_or_default())
            .collect();
        assert_eq!(names, ["shell", "feature/extract", "Claude", "codex"]);
    }

    // T-H8 (an extra entry without a workspace reference is skipped —
    // never a guess at a target):
    #[test]
    fn extras_without_a_workspace_reference_are_skipped() {
        let session = r##"{
            "workspaces": [{"name": "Alpha"}],
            "worktrees": [{"branch": "main", "path": "~/somewhere"}],
            "agentSessions": [{"cli": "claude", "title": "Lost", "cwd": "~/x"}]
        }"##;
        let plan = parse_herdr_sources(
            Some(session),
            HerdrImportOpts { worktree_checkouts: true, agent_sessions: true },
        )
        .unwrap();
        assert_eq!(plan.workspaces[0].tabs.len(), 1, "only the fallback tab");
    }

    // T-H9 (apply: collisions ride the shared machinery with the herdr
    // suffix — X → X from herdr → X from herdr 2, never overwriting):
    #[test]
    fn apply_collisions_use_the_herdr_suffix() {
        let session = r##"{"workspaces": [
            {"name": "Alpha"}, {"name": "Alpha"}
        ]}"##;
        let plan = parse_herdr_sources(Some(session), HerdrImportOpts::default()).unwrap();
        let live = WorkspaceData {
            workspaces: vec![Workspace {
                id: "live-1".into(),
                name: "Alpha".into(),
                ..Default::default()
            }],
            order: vec!["live-1".into()],
            ..Default::default()
        };
        let out = apply_herdr_import_plan(&live, &plan, &mut seq_ids());
        assert_eq!(
            out.workspaces.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(),
            ["Alpha", "Alpha from herdr", "Alpha from herdr 2"]
        );
    }

    // T-H10 (the cmux wrapper is untouched by the parameterization: the
    // same plan applied through it still suffixes `from cmux`):
    #[test]
    fn the_cmux_apply_wrapper_keeps_its_own_suffix() {
        let plan = CmuxImportPlan {
            workspaces: vec![CmuxImportWorkspace {
                id: "w1".into(),
                title: "Alpha".into(),
                cwd: None,
                tabs: Vec::new(),
                color: None,
            }],
            groups: Vec::new(),
        };
        let live = WorkspaceData {
            workspaces: vec![Workspace {
                id: "live-1".into(),
                name: "Alpha".into(),
                ..Default::default()
            }],
            order: vec!["live-1".into()],
            ..Default::default()
        };
        let out = apply_import_plan(&live, &plan, &mut seq_ids());
        assert_eq!(
            out.workspaces.iter().map(|w| w.name.as_str()).collect::<Vec<_>>(),
            ["Alpha", "Alpha from cmux"]
        );
    }
}
