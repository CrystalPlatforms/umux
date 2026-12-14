# umux v2.0.0 — Implementation Plan (Agents View, unread markers, sidebar switcher, umux Livebar)

**Source:** [`umux-v2.0.0-prd.md`](./umux-v2.0.0-prd.md); master PRD [`umux-prd.md`](./umux-prd.md) wins on conflicts (roadmap line: "**v2.0.0 — Agents View + sidebar switcher**").
**Stories:** #56, #57, #128, #129, #130, #135 — plus **#177–#184 (umux Livebar)**, whose 2026-10-28 discovery is recorded in the repo CLAUDE.md roadmap, not yet in either PRD; this plan carves it from that record and R2 syncs the PRDs. The Livebar is v2.0.0 scope per the CLAUDE.md roadmap (the authoritative record of the PO's 2026-10-28 decision; the PRD extracts simply predate it).
**Branch:** `autom` (base: origin/main @ b5bbcb1 — main moved past v1.9.1 outside AUTOM: privacy policy #142, ImportWizardDialog, transferWizard, storestation registry, ConPTY hardening #143, restart-tab #144).

## Ground truth already in the repo (checked before carving)

- **Agent status exists and is the foundation:** `src/agentStatus.ts` — the pure three-state machine (`idle | working | needs-attention`), injected clock, model v2 presence rules, `WaitingPingGate`; hosted by `WorkspaceShell.tsx` (the `statuses` map, `applySignal`, a 500 ms tick with the presence poll every 4th tick via the backend `panel_processes` command). `src/aiCli.ts` holds the closed known-CLI list (`claude`, `codex`, `gemini`, `aider`). The 2026-08-25 constraint clarification allows this process-table presence check; screen-content classification stays rejected.
- **Pure workspace model:** `src/workspaces.ts` — `Panel/Tab/Group/Workspace/WorkspaceState`, `flattenSidebar`, `activeTabOf`; the sidebar renders from it in `WorkspaceShell.tsx` (~5.5k lines — new logic MUST land in extracted pure modules, not inline).
- **Settings:** Rust-owned `store_core/src/settings_store.rs`; the TS mirror `src/settings.ts` (`coerceSettings` shape-coercion precedents: `defaultShell`, `sidebarWidth`); the CLI surface maps kebab-case keys through `SETTING_KEYS` (`src/settings.ts`) + `gatewayOps.ts` + `gateway_service.rs`; a `COMMAND_TABLE`/parity test keeps CLI help in sync.
- **Shortcut plumbing:** `src/shortcuts.ts` — pure `matchShortcut`, Ctrl+Shift+letter table (`n/t/h/e/w/z` used; arrows for workspace prev/next), `activeTagOf` exempts xterm's helper textarea.
- **Git metadata exists:** `src/tabBranch.ts` + backend `git_branch.rs` (async, cached, hidden without a repo) — the Livebar's git branch/worktree segments reuse this, satisfying "read async with cache, never under the PTY lock".
- **Second-window precedent:** the notification banner already runs as a second Vite entry (`banner.html` + `src/bannerEntry.ts` + `src/notificationBanner.ts`) in a dependency-free page — the Livebar popup follows the exact same pattern (`livebar.html`).
- **No tray yet:** `tauri = { version = "2.11.3", features = [] }` — the Livebar backend enables Tauri v2's built-in `tray-icon` feature (Linux renders it as an AppIndicator); no tray plugin in `Cargo.toml` today.
- **Folder per panel:** the speaking-panel `workingDirectory` (already rendered as folder lines, `src/tabFolders.ts`) feeds both the Agents View rows and the Livebar "Folder" segment.
- **Hard constraint to respect:** agent-status chips stay on workspace rows, never on tabs (issue #37 rework rule). Story #56's tab badge is an UNREAD badge, not a status chip — this plan keeps the distinction explicit.
- **Menu entries are NOT v2.0.0 scope:** per the v2.0.0 PRD, new controls get registry-driven menu entries when the ActionRegistry lands (v2.3.0).

## Carve decisions (made here so dispatch does not re-litigate)

1. **[SSH] tab ships visible with a coming-soon placeholder** (the PRD leaves visible-vs-hidden to /carve): the switcher's whole point is the three-surface structure (#130), label renaming is verifiable on all three tabs, and the v2.5.0 SSH view slots in without touching the switcher again. The placeholder states SSH arrives in v2.5.0.
2. **Unread = `needs-attention` AND panel not currently viewed.** "Viewed" = the user focused/activated the panel or typed into it (the same signals the status machine already consumes) — plain OS window focus never clears a marker (PRD assumption). Markers are runtime state; a restart starts clean.
3. **Agents View membership (pure rule):** a panel holds a row while (a) the presence poll reports a known AI CLI in its foreground, OR (b) its status machine is out of `idle` on OSC evidence; the row drops when presence is gone AND the status is back to `idle`, or the panel/tab/workspace closed (PTY lifetime). No process polling beyond the allowed closed-list presence check.
4. **Ordering key:** `lastSignalAt` per panel = timestamp of the last status transition or presence flip; rows sort newest-first.
5. **Livebar segment pool = 9:** `agent-status`, `workspace`, `folder`, `tab`, `agent-type`, `git-branch`, `worktree`, `time-running`, `unread` — the CLAUDE.md record names exactly these concepts and the count 9; git branch and worktree count separately (a folder inside a linked worktree shows the worktree name). `unread` renders as the whole-row underline while `needs-attention` & unviewed, drops on view. Default row: `agent-status | workspace | folder`. (Risk-registered: if HITL reads "git branch/worktree" as one segment, the pool becomes 8 — the configurator's data model absorbs either.)
6. **Livebar defaults ON** (`livebar.enabled: true`) — the recorded PO exception to off-by-default; the Agents View placement itself stays off by default (#135).
7. **Jump-to-unread shortcut = Ctrl+Shift+U** (free letter in the table). If webkitGTK's Ctrl+Shift+U unicode-entry chord interferes on Ubuntu in HITL, the fallback chord is Ctrl+Shift+J — one-line table change, decided at dispatch/HITL.
8. **One config drives panel + menu + preview:** the Livebar row model lives in one pure module; the Settings preview, the livebar window, and the tray menu labels all render from it. The frontend pushes a row+config snapshot to Rust for the native menu.

## Issues

### Issue B1 — Settings schema: agents view, switcher labels, livebar (+ TS mirror + CLI keys)
**Type:** enhancement
The persisted settings gain, additively (a pre-v2.0.0 settings.json loads unchanged, serde defaults): `agentsViewPlacement` (`"off" | "docked" | "separate"`, default `"off"`), `agentsViewSplitHeight` (number | null — the docked split's persisted height, `sidebarWidth` precedent), `switcherLabels` (`{ local, agents, ssh }`, defaults `"Local"/"Agents"/"SSH"`), and the livebar block `livebar` (`{ enabled: boolean, segments: string[] }`, default `{ enabled: true, segments: ["agent-status","workspace","folder"] }`). `coerceSettings` coerces all of them by the established shape rules (enum whitelist for placement; segment list filtered to the known 9, order preserved, deduped; labels fall back per-label when blank). The CLI/settings-gateway surface gains the kebab-case keys (`agents-view-placement`, `agents-view-split-height`, `switcher-label-local|agents|ssh`, `livebar-enabled`, `livebar-segments` comma-joined) so `umux settings set` and the UI toggle share one mapping — the v1.8.0 one-mapping rule.
**Acceptance criteria:**
- A settings.json written by v1.9.1 loads with placement `"off"`, labels at defaults, livebar `{ enabled: true, segments: default }` — round-trip test in the settings-store suite (tmpdir).
- `coerceSettings` passes: junk placement → `"off"`; blank label → that label's default; segment list with unknown/duplicate entries → filtered/deduped keeping first occurrence order; non-array → default three.
- `umux settings set agents-view-placement separate` (gateway path, app running) and the offline config path both persist the value; the existing settings parity tests extended to the new keys stay green.
- The Rust `Settings::default` and the TS `defaultSettings` agree byte-for-byte on every new key (the existing wire-shape test pattern).
**Files/scope:** `src-tauri/store_core/src/settings_store.rs` (+tests), `src-tauri/src/gateway_service.rs`, `src-tauri/cli/src/main.rs` (settings keys table), `src/settings.ts` (+`settings.test.ts`), `src/gatewayOps.ts` (+test).

### Issue B2 — Livebar backend: tray icon, native menu, livebar window shell
**Type:** enhancement
Story #177–#178/#180 (system-bar presence) + the window shell for #181–#183: enable Tauri v2's `tray-icon` feature; the app shows a static umux logo in the system bar (macOS menu bar with `icon_as_template` monochrome, Windows tray, GNOME top-bar AppIndicator). Left click on mac/Windows/KDE shows the livebar panel near the icon/cursor; on GNOME (AppIndicator has no popover API) the click opens the native menu, which lists one item per running agent (label rendered from the shared segment config) plus a persistent "Open Livebar" item that opens the panel near the cursor; right-click menu everywhere else. The Rust side owns a `livebar_update` invoke command taking the frontend's snapshot (rows + segment config) and rebuilding the menu items (coalesced — the agent stream can churn); menu/agent item clicks emit an event the frontend consumes (F6) to jump. The livebar window itself: frameless, always-on-top, skip-taskbar second WebviewWindow built at runtime (or predeclared hidden), positioned near the cursor/tray, shown/hidden on demand. Lives with the app window, NOT Storestation — with the app closed there is no tray icon (no daemon involvement). The window X/close behavior of the MAIN window stays unchanged (no close-to-tray).
**Acceptance criteria:**
- With the app running and the feature default-on, the tray/menu-bar icon appears on all three platforms (compile-verified on Windows/macOS; GNOME AppIndicator behavior HITL-verified by Adam on Ubuntu/Wayland).
- `livebar_update` rebuilds the menu: unit-test the pure menu-model builder (rows+config → menu item list, the "Open Livebar" item always last) and coalescing (N updates in one tick → one rebuild).
- The livebar window shows positioned near the cursor on demand and hides on demand; it never appears in the taskbar; the main window's close button keeps its current behavior (regression: existing close-confirm tests green).
- With `livebar.enabled = false` no tray icon is created and none is left behind after a runtime toggle off (create/remove lifecycle test).
- Menu item click and "Open Livebar" click emit the documented events with the row id payload (event-shape test on the Rust side).
**Files/scope:** `src-tauri/Cargo.toml` (features), `src-tauri/src/lib.rs` (builder setup), new `src-tauri/src/livebar.rs` (tray + menu model + window lifecycle + tests), `src-tauri/capabilities/default.json` (window permissions), tray icon assets.

### Issue F1 — Unread markers: pure model + signal plumbing (#56)
**Type:** enhancement
Story #56's state core: a new pure module `src/unreadMarkers.ts` — per-panel unread state derived from the OSC-derived agent stream: a panel entering `needs-attention` while NOT currently viewed becomes unread; viewing it (focus/activate/typed — the same signals `applySignal` already receives, plus "is this panel the rendered active one") clears it; OS window focus alone never clears; a marker never appears on a currently-viewed panel. The host (`WorkspaceShell`) records `lastSignalAt` per panel (last transition/presence flip — decision 4) and the "currently viewed panel id"; markers render as a ring around the unread panel, a badge on its tab, and a badge on its workspace row (a badge, NOT a status chip — the chip rule stands). The same unread set feeds #57 (F2), the Agents View underline rule, and the Livebar row underline.
**Acceptance criteria:**
- The pure model passes a transition table: needs-attention-on-unviewed → unread; view/typed → cleared; needs-attention-on-viewed → never marked; window-focus-only event → no change; re-signal while unread → still one marker (idempotent).
- An agent finishing in a background panel shows ring + tab badge + workspace-row badge; activating that panel clears all three (component tests over WorkspaceShell's seams, HITL on real sessions).
- A panel sitting in the ACTIVE tab's focused position never shows a marker, regardless of window focus churn.
- `lastSignalAt` updates on transitions/presence flips only (not per chunk) — ordering input is stable and unit-tested.
- With every panel viewed/idle the unread set is empty (no stale markers after the status machine's own focus/input clearing).
**Files/scope:** new `src/unreadMarkers.ts` + test; `src/WorkspaceShell.tsx` (host wiring: viewed-panel tracking, `lastSignalAt`, ring/badge rendering in `PanelSurfaces`, tab bar, sidebar rows); `src/agentStatus.ts` untouched (the machine stays as-is — markers are a layer above it).

### Issue F2 — Jump-to-panel navigation + jump-to-unread shortcut (#57)
**Type:** enhancement
The shared "land on this panel" routine the rest of the version reuses: a pure function over `WorkspaceState` (in `src/workspaces.ts`) that, given a panel id, returns the ordered actions to reach it — expand its group if collapsed, switch to its workspace, activate its tab, focus its panel — and the shell implements each action (the sidebar already knows how to do each individually; this composes them) and then clears the panel's unread marker (F1). Story #57 rides it: a new `jump-to-unread` command in `src/shortcuts.ts` (Ctrl+Shift+U per decision 7) landing on the MOST RECENTLY signaled unread panel; no unread panels → the shortcut is a no-op (no error UI).
**Acceptance criteria:**
- The pure navigator returns the exact action list for: panel in a collapsed group of a background workspace; panel in the active workspace's background tab; panel already active (empty/no-op list); unknown panel id (null).
- With several unread panels, Ctrl+Shift+U lands on the newest-signal one; pressing again cycles to the next-most-recent unread (documented behavior, unit-tested on the pure layer).
- Landing on a panel clears its unread marker (ring + both badges gone) — integration point tested with F1's model.
- The new command appears in `matchShortcut` tests (key + macOS `code` fallback paths) and collides with no existing binding; while a text field is focused it never fires (existing suppression rule).
**Files/scope:** `src/workspaces.ts` (+tests) or a sibling pure module; `src/shortcuts.ts` (+test); `src/WorkspaceShell.tsx` (action implementation).

### Issue F3 — Agents View data model: membership, ordering, rows (#128)
**Type:** enhancement
The pure `src/agentsView.ts`: consumes the F1 plumbing (statuses, presence map, `lastSignalAt`), the workspace model (panels → tab → workspace → group paths), folder data (`tabFolders.ts`'s speaking-panel working directory) and returns the ordered row list per decision 3 (alive while presence OR non-idle OSC status; dead on presence-gone + idle or PTY/tab/workspace close; sorted newest-signal-first). Each row carries: panel id, agent type (the presence name — the closed list), workspace name, tab name, folder path, current status, unread flag. This module is the single source both sidebar views and the Livebar render from.
**Acceptance criteria:**
- Membership transitions unit-tested: presence-on in an idle panel → row appears (a quietly waiting CLI is listed); presence-off + idle → row gone; presence-off + still working (OSC evidence) → row stays until idle; panel closed → row gone instantly (PTY lifetime).
- Ordering: two agents, the older-signal one active again → it jumps to top (newest-first, unit-tested).
- Row data complete and correct for a panel three levels deep (group > workspace > tab > panel) — path resolution tested against `flattenSidebar` fixtures.
- No process polling beyond the existing presence command; no terminal-content reads anywhere (greppable constraint, same as B5's rule in v1.9.0).
**Files/scope:** new `src/agentsView.ts` + test; no UI changes (F5/F6 render it).

### Issue F4 — Sidebar view switcher [Local][Agents][SSH] + renameable labels (#130)
**Type:** enhancement
The switcher row at the top of the sidebar (above the workspace list, below the app chrome): three tabs — Local (today's sidebar, default active), Agents (visible as a switcher tab ONLY in the `separate` placement mode, per #135), SSH (visible always, decision 1 — renders the coming-soon placeholder naming v2.5.0). Every label renames in place (double-click / context-menu Rename; INPUT with the existing text-field shortcut suppression) and persists through B1's `switcherLabels`; renames survive a restart. Active tab is runtime state (Local on launch — no persistence requirement in the story).
**Acceptance criteria:**
- The switcher renders Local + SSH (+Agents only when placement = `separate`); switching tabs swaps the sidebar body; Local shows exactly today's sidebar (pixel-parity checked by the existing WorkspaceShell suite staying green).
- Renaming each label persists (component test through the settings seam) and reloads after restart; blank input commits nothing (keeps the old label).
- The SSH placeholder states the feature arrives in v2.5.0 and offers no interactive dead-ends.
- With placement `off` (default) the Agents tab never appears; the switcher itself is always present (it carries Local).
**Files/scope:** `src/WorkspaceShell.tsx` (switcher + SSH placeholder; label rename UI), `src/settings.ts` coercion reused (B1), tests in `WorkspaceShell.test.tsx` + `settings.test.ts`.

### Issue F5 — Agents View UI + placement setting (#128/#129/#135)
**Type:** enhancement
The view itself, in both placements: **docked** — a section at the bottom of the Local sidebar behind a vertical (up-down) drag-resizable split (the sidebar's existing horizontal drag-resize code is the pattern; height persists via `agentsViewSplitHeight`); **separate** — a full view behind the [Agents] switcher tab (F4 hosts it). The section is a collapsed dark **AGENTS** header whose chevron is visible ONLY while agents are running (no EmptyState when empty — an empty section is just the header line, and with placement `off` nothing renders at all). Rows render F3's model: status chip + folder + tab name (plus workspace name when rows span workspaces); clicking a row runs F2's navigator (expand group → switch workspace → activate tab → focus panel → clear unread). The Settings control (#135): one choice — off (default) / docked split / separate tab — in `SettingsDialog`; switching modes changes only what the setting promises and the default leaves the sidebar exactly as before. Local panels only (SSH deferred per PRD).
**Acceptance criteria:**
- Placement `off` (default): no AGENTS header, no tab, no split — the sidebar behaves byte-identically to today (regression suite green).
- Docked: dragging the split changes the section height, persists across restart, respects a sensible minimum (the header line always visible); rows sorted newest-first; row click lands on the exact workspace/tab/panel and clears that panel's unread badge (component-tested; HITL per the PRD script).
- Separate: the full view lists the same rows; the [Agents] switcher tab appears only in this mode and disappears when the mode changes.
- The collapsed header's chevron appears when ≥1 row exists and disappears when the last agent exits; no EmptyState component renders in either placement.
- The Settings radio persists (`agents-view-placement` round-trip) and takes effect immediately without restart.
**Files/scope:** `src/WorkspaceShell.tsx` (docked split + AGENTS section + separate view + rows UI), `src/SettingsDialog.tsx` (placement control), tests alongside.

### Issue F6 — Livebar panel window: rows, segments, jump (#181–#183)
**Type:** enhancement
The livebar page: a third dependency-free Vite entry (`livebar.html`, the banner.html precedent) rendering F3's rows through the shared segment renderer (decision 8) — `agent-status` (chip), `workspace`, `folder`, `tab`, `agent-type`, `git-branch` + `worktree` (async via the existing tabBranch seam, cached, hidden without git — never under the PTY lock), `time-running` (live timer since the agent's detection), `unread` (whole-row underline while needs-input & unviewed, dropping on view). Config comes from B1's `livebar` settings; row click → open the main window first if closed (show+focus via the window API), then F2's navigator jump; Esc and outside-click (blur) close the panel. The page pushes its rows+config snapshot to B2's `livebar_update` (menu mirror) and consumes B2's jump events. The tray icon/panel re-appears with the app; X-close behavior of the main window unchanged (B2's guarantee).
**Acceptance criteria:**
- The livebar window lists one row per running agent, mirroring the agent-status stream within a moment of a change (same latency the sidebar chips show); rows sort newest-first.
- Clicking a row with the main window closed opens it and lands on the agent (HITL); Esc and an outside click each close the panel; the panel never appears in the taskbar.
- The segment renderer is pure and unit-tested per segment: default three render in order; `git-branch`/`worktree` hidden without a repo; `time-running` ticks; `unread` underline exactly while `needs-attention` & unviewed, gone after view.
- The same settings change (segments reordered in F7) is reflected in the panel rows, the tray menu labels, and the Settings preview — one-config-three-surface test (renderer called with identical inputs in all three).
- The page stays dependency-light (the banner page's constraint) and builds through the existing `tsc -b && vite build` with the new entry.
**Files/scope:** `vite.config.ts` (third entry), new `livebar.html`, `src/livebarEntry.ts` + `src/livebar.ts` (bridge/state) + `src/livebarSegments.ts` (pure renderer) + tests; `src/tabBranch.ts` reused.

### Issue F7 — Livebar Settings section: switch, drag&drop configurator, live preview (#177–#184)
**Type:** enhancement
The Settings section (present by default — `enabled: true` is the recorded PO exception): an on/off switch (off removes the tray icon via B2's lifecycle and stops the panel), and the segment configurator — the 9-segment pool (decision 5) as a drag&drop list producing the ordered `livebar.segments`, with a live preview row rendering sample data through F6's shared renderer (the preview is the panel's rendering, not a mock). One config drives panel + menu + preview (the F6 test asserts it). The pure reorder model (move/add/remove/cap) is unit-tested; persistence through B1.
**Acceptance criteria:**
- Drag&drop reorders segments; add/remove toggles pool membership; the result persists and survives restart; an empty selection is refused (minimum one segment — the header-less row needs at least one).
- The preview row re-renders on every config change with sample data and matches the livebar panel's rendering for the same config (shared-renderer test).
- Toggling the switch off hides the tray icon within a moment and removes no other behavior; on restores it (lifecycle asserted with B2's test seam).
- Configurator model unit tests: reorder, add, remove, duplicate rejection, unknown segment rejection, persistence round-trip.
- The section follows the existing SettingsDialog section patterns (no new settings-framework work).
**Files/scope:** `src/SettingsDialog.tsx` (+test), new `src/livebarConfig.ts` (pure reorder model + test), `src/livebarSegments.ts` reused.

### Issue R1 — README/docs: Agents View, markers, switcher, Livebar
**Type:** documentation
README gains the v2.0.0 user surface: unread markers (ring/tab badge/workspace badge, clear-on-view semantics), the jump-to-unread shortcut (the final chord after HITL), the Agents View (both placements, the AGENTS header behavior, local-panels-only note), the sidebar switcher with renameable labels, and the umux Livebar (per-platform system-bar behavior: mac template icon + click, Windows tray, GNOME AppIndicator menu-only with "Open Livebar"; the segment configurator; lives-with-the-app-window, no Storestation involvement; main-window X unchanged). The settings keys table (if the README carries one) learns the new keys. No `landing/` changes — docs-on-landing is v2.7 scope and every landing edit needs Adam's acceptance first (standing rule). Master-PRD "Planned"-flips-to-shipped wording is release-stage duty, not this issue.
**Acceptance criteria:**
- README documents every user-facing behavior B1–B7/F1–F7 shipped, and no README statement contradicts the PRDs (placement off-by-default; markers clear on view only; Livebar on-by-default exception stated).
- The README build/install path is unchanged for desktop users (`npm run tauri build` verbatim).
- No `landing/` file changes in the version's diff.
**Files/scope:** `README.md`; nothing else.

### Issue R2 — PRD sync: record the Livebar scope (#177–#184) in both PRDs
**Type:** documentation
The 2026-10-28 Livebar discovery lives only in the repo CLAUDE.md; per the repo rule ("discovery decisions are merged into the PRDs", "keep README and PRD in sync") this version's own scope must be readable from the PRDs at dispatch and release time: the master PRD gains the Livebar stories #177–#184 (user-story lines + roadmap v2.0.0 line extended + a Components entry for the tray/livebar backend) and the v2.0.0 extract gains a Livebar section mirroring the carve decisions above (segment pool, defaults, placement-on-by-default exception, GNOME menu constraint, local-only/no-daemon rules). Content is transcribed from the CLAUDE.md record + this plan — no NEW scope invented; anything the transcription surfaces as ambiguous is flagged in the extract as a HITL question, not silently decided.
**Acceptance criteria:**
- `plans/umux-prd.md` contains stories #177–#184 verbatim-in-meaning to the CLAUDE.md record, with the v2.0.0 roadmap line extended to name the Livebar.
- `plans/umux-v2.0.0-prd.md` gains the Livebar section (problem, stories, decisions, validation, out-of-scope: Host SSH segment deferred, Agent Wall listing note).
- The two PRDs and the CLAUDE.md roadmap agree on every Livebar fact; discrepancies (if any surface) are listed, not smoothed over.
- No code files change in this issue.
**Files/scope:** `plans/umux-prd.md`, `plans/umux-v2.0.0-prd.md`.

## Packages (order inside a package: independent → dependent)

### BACKEND (branch `autom`, Rust)
| # | Issue | Depends on |
|---|-------|------------|
| B1 | Settings schema: agents view, switcher labels, livebar (+ TS mirror + CLI keys) | — |
| B2 | Livebar backend: tray icon, native menu, livebar window shell | B1 (the `livebar.enabled` gate drives the tray lifecycle) |

B1 is the sole independent entry point; B2 follows it (its off-switch lifecycle test needs the key).

### FRONTEND
| # | Issue | Depends on |
|---|-------|------------|
| F1 | Unread markers: pure model + signal plumbing (#56) | B1 not required; independent |
| F3 | Agents View data model (#128) | F1 (statuses/`lastSignalAt`/unread inputs) |
| F2 | Jump-to-panel navigation + shortcut (#57) | F1 (the unread set); consumed by F5/F6 |
| F4 | Sidebar switcher + renameable labels (#130) | B1 (labels persist); independent of F1–F3 |
| F5 | Agents View UI + placement (#128/#129/#135) | F3, F4, F2, B1 |
| F6 | Livebar panel window (#181–#183) | B2, F1, F3, F2 |
| F7 | Livebar Settings section (#177–#184) | B1, F6 |

F1 and F4 (given B1) are the parallel-friendly starts; the rest chains.

### RESZTA (docs, config, landing)
| # | Issue | Depends on |
|---|-------|------------|
| R2 | PRD sync: Livebar scope into both PRDs | — (independent; only needs this plan) |
| R1 | README/docs | B1–B2, F1–F7 (documents what exists; last) |

## Indicated tests (run at the end of the version, after all packages)

Automated:
- `npm test` — full frontend suite: the new pure modules (`unreadMarkers`, `agentsView`, `livebarSegments`, `livebarConfig`, shortcuts additions) + `settings.test.ts` (new keys' coercion) + the existing `WorkspaceShell` suite staying green (the off-by-default parity guarantee).
- `npm run build` — `tsc -b && vite build` with the third entry (`livebar.html`) present.
- `cargo test --workspace` — settings-store round-trips/coercion for the new keys, the gateway settings-key mapping, `livebar.rs`'s pure menu-model + lifecycle tests, CLI parity tests (COMMAND_TABLE/`agent_context_parity`) extended to the new settings keys.
- `cargo build --workspace --locked` — CI parity (member versions move together; no lockfile drift).
- `cargo clippy --workspace` — lint gate per repo practice.

HITL (Adam, per the PRD validation strategy + the CLAUDE.md Livebar record):
- **Markers (#56):** an agent finishes in a background panel → ring + tab badge + workspace-row badge; they clear only after he views that panel; window focus alone never clears.
- **Jump (#57):** with several unread panels, one Ctrl+Shift+U lands on the most recent.
- **Agents View (#128/#129):** docked mode — `claude` in a background tab makes a row appear within a moment; clicking lands in that workspace/tab/panel and clears the badge; exit removes the row; newest signal on top; the split drag persists.
- **Placement (#135):** off/split/separate each behave as promised; the default leaves the sidebar exactly as before.
- **Switcher (#130):** all three labels rename and survive restarts; the SSH placeholder reads correctly.
- **Livebar (#177–#184), per platform:** GNOME AppIndicator — click opens the native menu listing agents; "Open Livebar" opens the panel near the cursor; Windows tray + macOS menu bar — click opens the panel (mac icon monochrome template); row click jumps (window opened first if closed); Esc/outside-click closes; configurator changes reflect in panel + menu + preview; the main window's X behavior unchanged.

## Risks

- **Livebar scope sourced outside the PRDs:** #177–#184 exist only in the CLAUDE.md record; R2 closes the gap, but until it lands, dispatch must treat CLAUDE.md + this plan as the Livebar source of truth. The "9-segment pool" enumeration (decision 5) is the plan's reading of a compressed record — HITL confirms; the configurator's data model absorbs a branch/worktree merge (8 segments) without schema churn.
- **GNOME AppIndicator is the constraint platform:** no popover API — menu-only click, menu rebuilt from a snapshot; menu churn from a chatty agent stream must be coalesced (B2's builder test is the gate); Wayland positioning of the panel near the cursor is best-effort (sizes and presence are the contract, per the Agent Wall precedent).
- **WorkspaceShell is 5.5k lines:** every new behavior lands in an extracted pure module first (`unreadMarkers`, `agentsView`, `livebarSegments`, `livebarConfig`); the shell only wires. Skipping the extraction would make the off-by-default regression guarantee untestable.
- **Marker-vs-machine interaction:** the status machine's own focus/input clearing (needs-attention → idle/working) must stay the sole clearer of chips; markers layer above it and add the viewed-tracking — double-clearing logic (machine + markers) drifting apart is the bug class to test for (F1's transition table pins it).
- **Ctrl+Shift+U on webkitGTK:** the GTK unicode-entry chord may compete on Ubuntu; decision 7 names the fallback (Ctrl+Shift+J) and the change is one table line.
- **Third Vite entry regression:** `banner.html` proves the pattern but `livebar.html` must not bloat — the dependency-light constraint is enforced by review, not tooling; `npm run build` catches entry-graph breaks.
- **Main moved forward outside AUTOM** (privacy policy, ImportWizardDialog, transferWizard, storestation registry, #143/#144): the Settings dialog and sidebar grew since v1.9.0's carve — F5/F7's SettingsDialog work and F4's sidebar work must be rebased on the CURRENT structure (this plan's file hints are from b5bbcb1).
