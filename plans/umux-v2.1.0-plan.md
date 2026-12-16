# umux v2.1.0 — Implementation Plan (herdr importer, Tabler icons, spring press feedback, accent & custom colors)

**Source:** [`umux-v2.1.0-prd.md`](./umux-v2.1.0-prd.md); master PRD [`umux-prd.md`](./umux-prd.md) wins on conflicts (stories #65, #66, #100, #101, #139, #140; deep module #22 HerdrImporter; roadmap line "**v2.1.0 — herdr importer + lucide icons + press feedback**" — the icon library changed from Lucide to Tabler at PO request, recorded in the per-version PRD).
**Branch:** `v2.1.0` (base: `v2.0.0` @ bd4fd26 — the v2.0.0 release may still be unmerged to `main`; that is the normal AUTOM chain).

## Ground truth already in the repo (checked before carving)

- **The cmux importer is triple-homed — herdr mirrors all three homes:** the pure TS engine (`src/cmuxImport.ts`, the wizard's brain), the pure Rust twin (`src-tauri/store_core/src/cmux_import.rs`, kept at parity by shared fixtures: `store_core/tests/cmux_parity.rs` vs `src/cmuxParity.test.ts` against `src/fixtures/cmux-plan-golden.json`), and the CLI pipeline (`umux workspaces import cmux`, `run_cmux_import` in `src-tauri/cli/src/main.rs`, `#[cfg(not(windows))]`). A read-only bridge feeds the wizard (`src-tauri/src/cmux_import.rs` → `read_cmux_import_sources`).
- **The wizard is already descriptor-based** (`src/ImportWizardDialog.tsx`, 2026-11-22 rework): `ImportWizardSource<S>` = title + scan/preview/apply; the four category checkboxes (`ImportScope`) are shared; sources today: cmux, transfer-import, transfer-export. Settings opens it from the Import dropdown ("from cmux", `data-testid="import-cmux"`, hidden on Windows via `isWindowsPlatform()` — the recorded 2026-08-30 discovery decision; cmux's files were never observed there).
- **The icon set grew past the PRD's count:** the per-version PRD says "17 in `WorkspaceShell`"; as of v2.0.0 there are **20 hand-rolled icon components** (Plus, ChevronDown, Pencil, Color, Minimize, Maximize, Close, SidebarCollapse, SidebarExpand, Pin, Folder, FolderFilled, FolderPlus, SplitHorizontal, SplitVertical, Separate, Refresh, Zoom, Unzoom, Settings — `src/WorkspaceShell.tsx` ~169–376). Plus the inline close SVGs: SettingsDialog header (~767), SettingsDialog livebar segment remove × (~1608, a fourth the PRD doesn't count), ImportWizardDialog header (~190), the update banner (~5526), and the mute bell (`NotificationMuteButton.tsx`, struck through by CSS — becomes `IconBell`/`IconBellOff`). No icon dependency exists in `package.json` yet.
- **The accent tokens already exist as CSS custom properties:** `src/app.css` `:root` defines `--accent: #6aa0ff`, `--accent-soft` (rgba .14), `--accent-line` (rgba .55), `--on-accent: #0b1020` — and every accent surface (primary buttons, row rails, tab strip, switch-on state, unread dot, switcher underline, selection wash, focused-pane outline) already reads them. Colored items already override per-node via local custom properties (`--row-rail-color` / `--tab-strip-color`), so **item color > global accent > default blue precedence is structurally in place** — #139 is "make the root vars settable", not a per-component hunt.
- **Press feedback is half-done:** `--press-scale: 0.97` exists; button-like controls compress on `:active` with `transition: transform 0.1s ease-out` (plain, not springy); `.settings-switch` already scales (v2.0.0 follow-up). `.menu-item`, `.tab-close`, `.workspace-row`, `.tab`, group rows only get a background highlight on `:active`. The `prefers-reduced-motion` neutralization (`--press-scale: 1`) exists and is pinned by `src/apple-design.test.ts`, whose current LIST_LIKE contract (rows/tabs/menu items/close = instant highlight, NO compression) the PRD now supersedes.
- **Colors:** `COLOR_PALETTE` (eight fixed hexes) lives in `src/workspaces.ts`; `setWorkspaceColor/setTabColor/setGroupColor` already accept ANY string and persist it as a plain optional field mirrored in the Rust store — so #140 is menu UI + light hygiene, no model change. `nearestPaletteColor` (import-time mapping) stays as-is (decision 5).
- **Settings plumbing:** Rust `settings_store.rs` (serde defaults, junk-tolerant load) + TS mirror `src/settings.ts` (`coerceSettings`, `SETTING_KEYS`, `applySettingByKey` — one mapping shared by the UI toggle, the gateway and the CLI). `accent` rides this exact pattern.
- **Untracked PO files in the worktree** (`cc-capture.bin`, `resize-probe.js`, `resize-probe.ps1`, `src-tauri/session_core/examples/`) — repo convention: leave them alone, never commit them; nothing in this version needs them.

## Carve decisions (made here so dispatch does not re-litigate)

1. **HerdrImporter is dual-homed like CmuxImporter — "same interface" means the same three surfaces:** the pure TS engine for the wizard (`src/herdrImport.ts`), the pure Rust twin in `store_core` (`herdr_import.rs`) sharing the fixtures/golden and the parity suites, and the CLI command `umux workspaces import herdr` (`--session` override, `--dry-run`, `--json`). The wizard is the user-facing surface of story #65; the Rust twin + CLI is what makes "same interface and parse → plan → apply pipeline as CmuxImporter" literal instead of approximate.
2. **The collision suffix is generalized, not duplicated:** `unique_name` (both languages) gains a suffix parameter; cmux passes `from cmux`, herdr passes `from herdr` (story #64's contract, applied per source tool). The plan/apply/preview machinery (`apply_import_plan`, `build_import_preview`, `build_preview_tree`) is shared as-is — herdr's plan reuses the cmux plan shape (workspaces + groups; herdr's groups simply come back empty if its format has none).
3. **The opt-in extras import as LAYOUT, not sessions:** "worktree checkouts" and "agent sessions" (explicit opt-in, both default OFF) each land as additional named TABS with their recorded paths as working directories on the imported workspaces. Nothing is spawned at import — umux's importers are strictly layout/definitions (cmux precedent, "import is strictly one-time"), and agent sessions do NOT create Storestation sessions. This is the plan's reading of story #65; it is stated here so HITL can correct it cheaply (it only widens the tab list the parser emits).
4. **Windows gating follows the cmux precedent:** the herdr wizard entry and the CLI subcommand are hidden on Windows until herdr's file layout is observed there (the same rationale the PO recorded for cmux on 2026-08-30). One-line to revert if HITL shows herdr files on Windows.
5. **Import-time color mapping is unchanged:** cmux (and herdr) imported colors keep landing on the nearest fixed palette entry. Custom colors (#140) are a UI feature for umux's own nodes; the importers' shipped contract stays frozen (the parity goldens do not move).
6. **Icon scope = in-app UI icons only.** The Tauri bundle icons (the app logo, installer art) are out of scope. All hand-rolled SVGs in `src/` are replaced by `@tabler/icons-react` (exact pinned version, named imports only for tree-shaking); the mapping table is committed with the icons issue at `plans/umux-v2.1.0-icon-mapping.md` and reviewed by the PO at HITL (PRD: substitutions flagged, closest-equivalent accepted, not pixel-identical).
7. **The press contract changes for list-like elements too** (PRD supersedes the old test contract): `.menu-item`, `.tab-close`, `.workspace-row` (+ group rows), `.tab` compress on `:active` via `var(--press-scale)` like everything else, and ALL press rules move from plain ease-out to one shared spring-like return easing token (per /apple-design). `apple-design.test.ts` is updated to the merged contract; the reduced-motion neutralization test stays untouched and green.
8. **Accent value model:** `accent: 'default' | '#rrggbb'` (strict lowercase 6-digit hex everywhere it is SET — Settings picker, CLI, gateway; junk coerces to `'default'` on LOAD, the repo's standard strict-on-set/tolerant-on-load split). Applying it sets the root custom properties: `--accent` = the hex, `--accent-soft`/`--accent-line` = the same hex at the existing alphas (.14/.55), `--on-accent` = black-ish or white-ish chosen by relative luminance threshold. `'default'` clears the inline overrides and the stylesheet's `#6aa0ff` blue rules again. A native `<input type="color">` (which emits exactly lowercase `#rrggbb`) is the Custom picker both in Settings and in the Color context menu (#140).
9. **Fixture strategy for the unofficial format:** commit `src/fixtures/herdr-session.json` — a real capture from the PO's herdr install if reachable at implementation time, otherwise synthesized from the format notes and labeled as such in the file header; the golden `herdr-plan-golden.json` is generated once both parsers agree, then frozen for the parity suites. herdr files stay strictly read-only (checksum test, mirroring `import_cmux_leaves_the_cmux_sources_byte_identical`).

## Issues

### Issue B1 — Herdr importer core: `store_core::herdr_import` (deep, pure) (#65, #22)
**Type:** enhancement
The Rust twin: a new pure module mirroring `cmux_import.rs` — parse → plan → apply over herdr's saved session state (unofficial format; workspaces, tabs, panes → one umux tab per pane, working directories onto panels). Sources arrive as STRINGS, nothing touches I/O; a malformed PRESENT session file errors naming it before any state exists, per-entry damage is skipped, `None` = flat import. The collision suffix goes through the generalized `unique_name` (`from herdr`). The two opt-in extras (decision 3) are parse-time flags: `worktree_checkouts` and `agent_sessions` add their tabs only when the caller passes the flag. Reuses the shared plan model and apply machinery (decision 2). Fixtures per decision 9.
**Acceptance criteria:**
- `parse_herdr_sources(session_json: Option<&str>, opts)` returns the plan (workspaces in source order, one tab per pane, directories carried); a malformed present file errors with a message containing "herdr"; `None` yields an empty plan (no-op apply).
- With both opt-in flags off (the default), no worktree/agent-session tabs appear; with each flag on, its tabs appear — four-way unit test (off/off, on/off, off/on, on/on).
- Collision: `X` → `X from herdr` → `X from herdr 2` (numbered, never overwriting; shared with cmux through the parameterized `unique_name`, whose cmux call sites still produce byte-identical names).
- Unit tests cover: happy path, missing/extra fields, malformed input (error names the file), collisions, and the opt-in matrix — against the committed fixture(s).
- `apply_import_plan` behavior for herdr plans is covered by the existing apply tests' contracts (groups empty case included: an empty-plan apply is a no-op).
**Files/scope:** new `src-tauri/store_core/src/herdr_import.rs` (+ module tests), `src-tauri/store_core/src/cmux_import.rs` (suffix parameterization only — behavior unchanged), `src-tauri/store_core/src/lib.rs` (mod), `src/fixtures/herdr-session.json`, `src/fixtures/herdr-plan-golden.json`, new `src-tauri/store_core/tests/herdr_parity.rs`.

### Issue B2 — herdr read-only source bridge (Tauri command) (#66)
**Type:** enhancement
The thin boundary, mirroring `src-tauri/src/cmux_import.rs`: locate herdr's saved session file per platform using cmux's location conventions (Linux `~/.config/herdr/…`; macOS `~/Library/Application Support/herdr/…`; Windows `%APPDATA%/herdr/…` — best-effort, the exact filename resolved by a pure, unit-tested picker), read it with `read_to_string` only, hand the CONTENTS to the caller as strings. Missing/unreadable = `None` (flat import), never an error. Strictly read-only: nothing here ever writes, renames, or deletes under herdr's directories (story #66).
**Acceptance criteria:**
- `read_herdr_import_sources` is registered in `lib.rs`'s `invoke_handler` and returns `{ session: string | null }` from the frontend.
- The file-picker logic (which file is the live session store; backups skipped) is a pure function with unit tests: pick order, backup skip, empty directory → `None`.
- A missing herdr directory yields `{ session: null }` — no error path (component test via the wizard's empty state in F5).
- A module-header doc comment states the read-only guarantee and the per-platform paths (the convention note, same as the cmux bridge's).
**Files/scope:** new `src-tauri/src/herdr_import.rs`, `src-tauri/src/lib.rs` (module + command registration).

### Issue B3 — CLI: `umux workspaces import herdr` (#65)
**Type:** enhancement
**Depends on:** B1
The CLI pipeline mirroring `run_cmux_import`: read herdr's session store from the conventional path (`--session` overrides; the same locations B2 documents, kept in step by convention — the CLI must not pull in the Tauri crate), parse → plan → apply through `store_core::herdr_import`; `--dry-run` prints the collision-resolved preview tree and writes nothing; `--json` prints the machine document; success prints "Imported N workspaces and M groups from herdr." The two opt-in extras ride as CLI flags (`--worktrees`, `--agent-sessions`). Windows refuses the subcommand with a clear message (decision 4, the cmux precedent). Help text/keys lists updated everywhere they enumerate import targets.
**Acceptance criteria:**
- Dry-run prints the preview tree and leaves the store byte-identical (test, mirroring `import_cmux_dry_run_prints_the_plan_and_writes_nothing`).
- Apply persists with suffixed collisions and leaves the herdr source byte-identical (checksum test, mirroring `import_cmux_leaves_the_cmux_sources_byte_identical`).
- A malformed source errors naming the file, store untouched (mirroring `import_cmux_malformed_source_names_the_file_and_spares_the_store`).
- On Windows the subcommand exits non-zero with a clear refusal (the cmux Windows path's twin).
- `--worktrees`/`--agent-sessions` map to B1's parse flags (one integration test with a flag on).
**Files/scope:** `src-tauri/cli/src/main.rs` (arg wiring, `run_herdr_import`, help text blocks ~4765/4794/6086/6100), `src-tauri/cli/tests/cli.rs` (new cases beside the cmux ones).

### Issue B4 — Accent setting plumbing: Rust store + CLI key (#139)
**Type:** enhancement
The persisted Settings gain `accent` (Rust: `accent: Option<String>`, serde default `None` = the default blue; `Some` only ever holds a strict lowercase `#rrggbb`). Load stays junk-tolerant (anything not a strict hex coerces to `None` — a hand-edited settings.json can never poison the field); SET is strict. The CLI/settings surface gains the `accent` key: `umux settings set accent "#2f7d52"` persists, `settings set accent default` clears to `None`, junk values are refused with badParams naming the two valid shapes (`default` or `#rrggbb`), `settings get accent` prints the hex or "default". The TS mirror of this contract lands with F6 (one mapping rule — the Rust side defines the wire shape here so F6 consumes it).
**Acceptance criteria:**
- A settings.json without `accent` (every pre-v2.1.0 file) loads unchanged; an untouched round-trip stays byte-identical (settings-store round-trip test).
- `settings set accent "#2f7d52"` persists and survives reload; `settings set accent default` clears; `settings set accent red` / `#fff` / `#GGGGGG` refuse with badParams naming valid shapes (extends the `retrofit_json.rs` refusal tests).
- `settings get accent` prints the stored hex or "default" (extends the `settings get` suite / `three_worlds.rs` patterns).
- The help text's key list and the "values" line mention `accent` (the COMMAND_TABLE/parity pattern keeps CLI help in sync).
**Files/scope:** `src-tauri/store_core/src/settings_store.rs` (+tests), `src-tauri/cli/src/main.rs` (settings_get/settings_set/help), `src-tauri/cli/tests/` (retrofit_json.rs, three_worlds.rs extensions).

### Issue F1 — Tabler icons: replace every hand-rolled SVG (#100)
**Type:** enhancement
Introduce `@tabler/icons-react` (exact pinned version in `package.json`, MIT, named imports only — tree-shaking is a stated requirement) and swap every hand-rolled SVG for the closest Tabler equivalent (https://tabler.io/icons): the 20 icon components in `WorkspaceShell.tsx`, the duplicated inline close SVGs (SettingsDialog header, SettingsDialog livebar segment ×, ImportWizardDialog header, the update banner), and the mute bell — which becomes the `IconBell`/`IconBellOff` PAIR (the CSS strike-through trick dies; the muted state renders `IconBellOff` directly, behavior unchanged). Size via the `size` prop, stroke via the `stroke` prop, each set once as shared defaults so all icons match. Pin/folder color-marker tinting must survive: the tint paths pass `style`/`color` through Tabler's props. The mapping table (hand-rolled name → Tabler component, every not-1:1 substitution flagged) is committed at `plans/umux-v2.1.0-icon-mapping.md` for PO review.
**Acceptance criteria:**
- `npm run build` passes with the dependency pinned exact (no `^`/`~`).
- A new source-text guard test asserts: no raw `<svg` element remains in any `src/**/*.tsx`, and no locally defined icon components remain in `WorkspaceShell.tsx` (the "no hand-rolled SVG in src/" validation, enforced going forward).
- All icons render in Settings (incl. the livebar configurator), the import wizard, the update banner, and the mute button — with both bell states reachable in tests (`IconBell` ⇄ `IconBellOff` toggling).
- The color-marker tint on pin/folder glyphs works exactly as before (existing #69/#70 tint tests stay green, adapted to prop passthrough).
- Icon-bearing controls keep their sizes (`--control-size` / `--close-size` suites in `apple-design.test.ts` and `design-tokens.test.ts` stay green).
- The mapping table is committed and flags every non-1:1 substitution (PRD requirement; PO reviews at HITL).
**Files/scope:** `package.json` (+lockfile), `src/WorkspaceShell.tsx`, `src/SettingsDialog.tsx`, `src/ImportWizardDialog.tsx`, `src/NotificationMuteButton.tsx` (+test), new guard test, `plans/umux-v2.1.0-icon-mapping.md`.

### Issue F2 — Spring press feedback on every interactive element (#101)
**Type:** enhancement
Extend the press contract to the elements that still lack it — `.menu-item`, `.tab-close`, `.workspace-row` (and its group-row twins), `.tab` compress on `:active` via `transform: scale(var(--press-scale))` — and upgrade ALL press easing from plain ease-out to one shared spring-like return token (e.g. `--press-ease`, a cubic-bezier with overshoot per /apple-design), `.settings-switch` and every existing compressing control included. `prefers-reduced-motion` keeps neutralizing all movement (`--press-scale: 1` — existing behavior, untouched). This makes the standing rule (story #101, already recorded in repo CLAUDE.md) true everywhere on the day it ships. The instant-highlight background feedback on list-like rows STAYS — compression is added on top, not swapped in.
**Acceptance criteria:**
- `apple-design.test.ts` updated to the merged contract: every control in the (extended) BUTTON_LIKE and the former LIST_LIKE lists compresses on `:active` via `var(--press-scale)`, and the press `transform` transitions reference the new spring easing token (the token's presence asserted in `:root`).
- The `prefers-reduced-motion` neutralization test (existing) stays green unchanged.
- Hover, selection, focus, and background-highlight behavior outside the press rules is unchanged (diff limited to the press declarations + the token).
- Keyboard focus rings are unaffected (`:focus-visible` rules untouched — press is pointer-only feedback on `:active`).
**Files/scope:** `src/app.css`, `src/apple-design.test.ts`.

### Issue F3 — Custom color entry in the Color context menus (#140)
**Type:** enhancement
Add a "Custom…" entry to the existing Color context-menu submenu for workspaces, tabs, and groups (`WorkspaceShell.tsx` color picker, ~5750–5808), opening the native color picker (`<input type="color">`); the picked strict lowercase `#rrggbb` lands through the existing `setWorkspaceColor`/`setTabColor`/`setGroupColor` (they already accept any hex and persist it as a plain optional string in both stores). Toggle semantics mirror the palette rows: picking Custom when the node already wears that exact custom color clears it (key dropped, byte-identical to never-colored). The current-color marker labels work for custom colors too ("picked — again to clear"). The fixed eight stay; this entry sits beside them. Supersedes v1.5.0's fixed-palette-only rule per the PO (2026-09-12) — noted in the menu code comment so nobody "fixes" it back.
**Acceptance criteria:**
- The Custom entry applies an arbitrary hex to a workspace, a tab, and a group; the row/rail tint updates immediately and persists across restart (store round-trip through the ordinary save flow).
- Choosing the same custom color again clears it (key dropped — persistence test asserts the color key is ABSENT in the saved doc).
- The Color submenu shows Custom for all three node kinds (workspace, tab, group) and keeps Clear + the eight palette rows (menu component tests).
- An older config with only palette colors loads and renders unchanged; a hand-edited non-hex `color` string does not crash the shell (render path tolerance — existing behavior preserved, pinned by a test).
- The cmux/herdr importers' nearest-palette mapping is untouched (their parity suites stay green — decision 5).
**Files/scope:** `src/WorkspaceShell.tsx` (color picker menu), `src/workspaces.ts` (only if a small normalize/validate helper is warranted), `WorkspaceShell.test.tsx`, `workspaces.test.ts`.

### Issue F4 — TS herdr engine + parity suite (#65)
**Type:** enhancement
**Depends on:** B1 (semantics + fixtures; implement after B1 merges its decisions)
`src/herdrImport.ts` — the TS twin of the Rust herdr importer, same parse → plan → apply semantics, `from herdr` suffix through the generalized collision helper in `cmuxImport.ts` (suffix parameterized on this side too; cmux behavior byte-identical). Parity is enforced the established way: `src/herdrParity.test.ts` compares the TS plan against the same committed golden the Rust `herdr_parity.rs` reads — drift between the two importers breaks one suite before a release.
**Acceptance criteria:**
- `herdrImport.test.ts` covers: happy path, missing/extra fields, collisions (`from herdr` numbering), malformed input (rejects with the file-naming message), and the opt-in extras matrix — against the committed fixture(s).
- `herdrParity.test.ts` compares TS vs golden (the exact fixture files B1 committed).
- `cmuxImport.test.ts` and `cmuxParity.test.ts` stay green (the suffix parameterization changed no cmux behavior).
- The module is pure: no I/O imports, no input mutation (the header documents it like cmuxImport.ts's).
**Files/scope:** new `src/herdrImport.ts` + `herdrImport.test.ts` + `herdrParity.test.ts`, `src/cmuxImport.ts` (suffix parameterization), `src/fixtures/*` (shared with B1).

### Issue F5 — herdr wizard: descriptor, opt-in checkboxes, Settings entry (#65)
**Type:** enhancement
**Depends on:** B2 (the invoke), F4 (the engine)
A `herdrImportSource` descriptor in `ImportWizardDialog.tsx` mirroring `cmuxImportSource`: title "Import from herdr", scan reads the sources through `read_herdr_import_sources` and parses (a malformed present file rejects → the existing failure state), apply hands the previewed state back. The wizard's scope picker gains DESCRIPTOR-DECLARED extra checkboxes — "Worktree checkouts" and "Agent sessions", both default OFF, rendered only for sources that declare them (cmux/transfer wizards render none) — and the herdr preview re-parses with the flags derived from the checkbox state (preview is cheap and pure; the last-call-wins guard already in the dialog covers churn). Settings' Import dropdown gains "from herdr" beside "from cmux" with the same Windows gating (decision 4); `WorkspaceShell` wires the new wizard kind at its two seam points (`setWizardKind` at the menu action, the mount beside the cmux wizard).
**Acceptance criteria:**
- The Import menu shows "from herdr" next to "from cmux" (hidden on Windows, same rule as cmux — `SettingsDialog.test.tsx` covers both).
- The herdr wizard walks scan → live preview → apply; empty sources land the empty state with herdr wording; a malformed source lands the failure state naming herdr (extends `ImportWizardDialog.test.tsx`'s cmux-source suite).
- The two opt-in checkboxes render ONLY in the herdr wizard, default unchecked; toggling one changes the preview (extra tabs appear/disappear) — component tests on both states.
- Apply persists exactly the previewed state (the shared one-computation guarantee holds — the dialog's mechanics are untouched).
- The cmux and transfer wizards render no extra checkboxes and behave byte-identically to today (their suites stay green).
- Through a full wizard run nothing writes to herdr's files (the bridge is read-only by B2; the wizard test asserts only reads happen).
**Files/scope:** `src/ImportWizardDialog.tsx` (+test), `src/SettingsDialog.tsx` (import menu, ~1055; +test), `src/WorkspaceShell.tsx` (wizardKind wiring ~5404/5548), `src/importWizard.ts` (only if the descriptor type needs the extra-scope declaration).

### Issue F6 — Accent color: Settings section, TS settings mirror, root-var application (#139)
**Type:** enhancement
**Depends on:** B4 (the wire shape + CLI key)
The TS side of `accent`: `settings.ts` gains `accent: 'default' | '#rrggbb'` (default `'default'`; `coerceSettings` tolerates junk → `'default'`, mirroring the Rust load), the `accent` key joins `SETTING_KEYS`/`applySettingByKey`/`readSettingByKey` with the same strict-on-set contract B4 defined (so the gateway/app surface and the CLI stay one mapping — the v1.8.0 rule). `SettingsDialog` gains an Accent section: the eight palette swatches, Custom (the native picker, shared with F3's decision 8 behavior), and Default — with a small live preview swatch. The shell (or an App-level effect) applies the setting to the document root per decision 8: `--accent`, `--accent-soft` (.14 alpha), `--accent-line` (.55 alpha), and a luminance-computed `--on-accent`; `'default'` removes the overrides so the stylesheet's blue rules again. Precedence needs no per-component work (ground truth: colored nodes already override via local custom properties).
**Acceptance criteria:**
- Picking each of the eight swatches, a custom color, or Default immediately updates the root custom properties (component test asserting the inline `--accent`/`--accent-soft`/`--accent-line`/`--on-accent` values per pick — including the `'default'` case removing them).
- With a workspace/tab/group color set, the item keeps its own color while the global accent changes everywhere else; unsetting the item returns it to the accent (extends the existing row-tint tests).
- The accent persists across restart (settings round-trip through `save_settings`); junk `accent` in a settings.json loads as `'default'` (`coerceSettings` test).
- `applySettingByKey('accent', …)` accepts a strict hex / `default` and refuses junk (unit tests beside the existing settings-key table tests); `readSettingByKey`/`readAllSettings` carry the key.
- The luminance helper picks dark-on-accent for light accents and light-on-accent for dark ones (pure-function tests around the threshold; the default blue keeps today's dark `--on-accent`).
- The Settings section is keyboard-reachable and each swatch is labelled (accessible name = the palette name / "Custom" / "Default").
**Files/scope:** `src/settings.ts` (+`settings.test.ts`), `src/SettingsDialog.tsx` (new section; +test), `src/WorkspaceShell.tsx` or an App-level effect (root-var application; +test), `src/app.css` (only if a token needs declaring — the vars already exist).

### Issue R1 — README: herdr import + status notes
**Type:** documentation
**Depends on:** B1–B4, F1–F6 (documents what exists; last)
README gains the herdr import section beside the cmux one: what the wizard imports (workspaces, tabs, panes, directories; the two opt-in extras), the CLI command with its flags, the strictly read-only guarantee (checksum-tested), the Windows gating, and the unofficial-format caveat (fixes are best-effort, after the fact — the PRD's assumption stated to users). The per-version PRD's status line flips from "planned" to shipped-status ONLY at `/release-product` (repo convention) — this issue drafts nothing there; the icon mapping table already lands with F1. No `landing/` changes: the landing rule requires Adam's acceptance gate and the v2.7 rebuild owns the docs site.
**Acceptance criteria:**
- README documents herdr import end-to-end (wizard path, CLI command + flags, opt-ins, read-only, platforms, unofficial-format caveat) with no claims beyond what shipped.
- No code files change in this issue.
**Files/scope:** `README.md`.

## Packages (order inside a package: independent → dependent)

### BACKEND (Rust)
| # | Issue | Depends on |
|---|-------|------------|
| B1 | Herdr importer core: `store_core::herdr_import` (deep, pure) | — |
| B2 | herdr read-only source bridge (Tauri command) | — (path conventions documented independently) |
| B4 | Accent setting plumbing: Rust store + CLI key | — |
| B3 | CLI: `umux workspaces import herdr` | B1 (the parse/apply surface) |

B1, B2, B4 are the parallel-friendly entry points; B3 chains after B1.

### FRONTEND
| # | Issue | Depends on |
|---|-------|------------|
| F1 | Tabler icons swap (#100) | — |
| F2 | Spring press feedback everywhere (#101) | — |
| F3 | Custom color entry in Color menus (#140) | — |
| F4 | TS herdr engine + parity suite | B1 |
| F6 | Accent Settings section + root-var application | B4 |
| F5 | herdr wizard + Settings entry | B2, F4 |

F1, F2, F3 are fully independent; F4 needs B1's semantics/fixtures; F6 needs B4's wire shape; F5 is the frontend collector (B2 + F4).

### RESZTA (docs, config, landing)
| # | Issue | Depends on |
|---|-------|------------|
| R1 | README: herdr import + status notes | B1–B4, F1–F6 (last) |

No landing work (the acceptance gate + the v2.7 rebuild own it); no config work (version numbers are immutable; the release bumps ride `/release-product`).

## Indicated tests (run at the end of the version, after all packages)

Automated:
- `npm test` — the full frontend suite: the new pure modules (`herdrImport`, `herdrParity`), the guard test (no raw `<svg>` in `src/`), the updated `apple-design.test.ts` (merged press contract + spring token), `settings.test.ts` (the `accent` key's coercion + strict set), the extended `ImportWizardDialog`/`SettingsDialog`/`WorkspaceShell` suites — and every existing suite staying green (the off-by-default guarantees: cmux/transfer wizards byte-identical, importers' palette mapping frozen, reduced-motion neutralization untouched).
- `npm run build` — `tsc -b && vite build` with `@tabler/icons-react` in the graph (tree-shaking sanity: the bundle must not balloon; eyeball the size vs v2.0.0).
- `cargo test` (from `src-tauri/`) — `store_core` herdr importer units + `herdr_parity.rs`, the cmux suites proving the suffix parameterization changed nothing, settings-store `accent` round-trips/coercion, CLI tests (`cli.rs` herdr import cases, `retrofit_json.rs` settings refusals, `three_worlds.rs` parity).
- `cargo build --workspace --locked` — CI parity (no new Rust dependencies are expected in this version; the lockfile must not drift).
- `cargo clippy --workspace` — lint gate per repo practice.

Nothing here touches the daemon/replay path, so the `cargo build --workspace` + `umux-storestation stop` replay-testing dance does NOT apply. The untracked PO files (`cc-capture.bin`, `resize-probe.js`, `resize-probe.ps1`, `src-tauri/session_core/examples/`) are bypassed by every command above (repo convention: never committed, never cleaned).

HITL (Adam, per the PRD validation strategy):
- **herdr import (#65/#66):** on his Ubuntu machine — the wizard imports his herdr workspaces; checksum herdr's files before/after (untouched); collisions suffixed `from herdr`; opt-in extras bring the worktree/agent tabs only when checked; `umux workspaces import herdr --dry-run` matches the wizard's preview.
- **Icons (#100):** side-by-side visual check of the swap (Settings, import wizard, update banner, mute bell both states); the mapping table's flagged substitutions reviewed and accepted.
- **Press (#101):** every menu item, row, switch, and button presses with a springy return; `prefers-reduced-motion` on means no movement anywhere.
- **Accent (#139):** pick each of the eight palette colors, then a custom picker color, then Default — every accent surface follows immediately; a colored workspace/tab/group keeps its own color; unsetting returns it to the accent; restart keeps the choice.
- **Custom colors (#140):** the Custom entry colors a workspace, a tab, and a group arbitrarily; choices persist across restarts; older configs load unchanged.

## Risks

- **herdr's format is unofficial and undocumented** (the PRD's own assumption): the parser is best-effort by design; the fixture is the contract. If the PO's real capture disagrees with the synthesized fixture, B1/F4 re-cut the fixture + golden together (both suites break loudly by construction) — never one side alone.
- **Icon visual drift:** Tabler's shapes are NOT pixel-identical (the PO accepted closest-equivalent on review); the risk is a metaphor reading differently (e.g. the split icons). Mitigation: the mapping table flags every substitution; HITL is a hard gate before release; the guard test keeps the set from re-diverging.
- **`@tabler/icons-react` bundle size:** a barrel-style import (`import * as Icons`) would drag the whole set into the bundle. Named imports are a stated requirement; `npm run build` size eyeball + the guard test are the checks.
- **Press-feel tuning is subjective:** the spring curve (one token) is a starting point; HITL may send it back — the change is one line in `:root` by construction (that is why decision 7 makes every rule reference the token).
- **Accent derivation vs readability:** `--on-accent` computed by luminance threshold can pick a marginal contrast for mid-luminance customs; the threshold test pins the default blue's current behavior, and HITL walks the eight palette colors plus a dark custom — if a swatch reads badly, the threshold moves (one constant).
- **WorkspaceShell is ~6.2k lines:** the F3 menu work and F5 wizard wiring are surgical (the color picker and wizard seams are already extracted shapes); no new logic belongs inline — anything non-trivial goes to a pure module first (the v2.0.0 rule).
- **The opt-in extras' meaning could be read wider** (real session restoration): decision 3 fixes the narrow reading (layout-only); if HITL wants more, that is a scope conversation for the PO, not a dispatch-time improvisation.
