# CLAUDE.md

umux is an open-source terminal workspace manager (a "cmux alternative") for **Linux (Ubuntu/Wayland), Windows, and macOS**. It's a single Tauri v2 desktop app with its own embedded terminal surface — not a tool that manipulates external windows. Users group terminals into named **workspaces** (typically one per project), each holding **terminal tabs** (separate terminal windows, since issue #37's rework) that split into **any number of resizable panels** (unlimited from v0.2.0; originally capped at two). The app inspects the terminal byte stream for AI-CLI completion signals (OSC 9;9 / OSC 99 / OSC 777 escape sequences, which Claude Code emits automatically) and fires a native desktop notification when a long-running task finishes.

## Directory map

- `src/` — React + TS frontend (entry `main.tsx` → `App.tsx`), tests next to the sources
- `src-tauri/` — Rust workspace: the app (`src/`) plus the crates `cli/`, `session_core/`, `store_core/`, `storestation/`, `tui/`
- `landing/` — public website, deployed by Cloudflare Pages
- `plans/` — PRDs and implementation plans
- `crs-assets/` — the PO's design assets
- `.github/workflows/` — CI and release builds
- `dist/`, `vite.config.js`, `*.tsbuildinfo` — generated and gitignored, don't edit

<important if="you are planning work, checking scope, or need the roadmap">

- `plans/umux-prd.md` is the master PRD and the source of truth; on any conflict it wins. Each version has an extract `plans/umux-vX.Y.Z-prd.md`. `README.md` is the user guide. Keep them in sync when scope changes.
- Latest release: **v2.0.4**. Upcoming: v2.1.0 herdr importer, icons, press feedback, accent color → v2.2.0 command palette + shortcut editor → v2.3.0 native menus + pinned tabs → v2.4.0 teammates as panes → v2.5.0 SSH View → v2.6.0 multi-window → v2.7.0 landing redesign + docs → v2.8.0 Agent Wall → v2.9.0 reserved.
- Version numbers change only on Adam's explicit call. Never renumber or propose renumbering.
- The Ecosystem (Bridge, PWA, Android app, v3.0.0) lives on the `development` branch with its own PRD.
- Check what is actually implemented before assuming a planned component exists.
- **Never create PRD-type GitHub issues.** A PRD lives in `plans/` only, even when a skill says to file it as an issue.

</important>

<important if="you need to run commands to build, test, or run the app or the landing">

Frontend (from repo root):
- `npm run dev` — Vite dev server only (port 5173).
- `npm run build` — `tsc -b && vite build` → outputs to `dist/` (which Tauri bundles).
- `npm test` — Vitest run (single shot). `npm run test:watch` for watch mode.
- Run one test file: `npm test -- EmptyState` (or `npx vitest run src/EmptyState.test.tsx`).

Full app (Rust + frontend together, via Tauri):
- `npm run tauri dev` — launches the desktop window; runs `npm run dev` (configured as `beforeDevCommand` in `tauri.conf.json`) and loads it.
- `npm run tauri build` — production bundle; runs `npm run build` first.
- The Rust backend is normally exercised through Tauri. To iterate on it in isolation: `cd src-tauri && cargo build` / `cargo check` / `cargo test`.

Frontend tests use **Vitest + jsdom + @testing-library/react**. Vitest config lives inline in `vite.config.ts` (globals enabled, setup file `src/setupTests.ts`) — there is no separate vitest config. Rust tests exist: `src-tauri/cli/tests/` and `src-tauri/storestation/tests/` — run `cargo test` from `src-tauri/`.

</important>

<important if="you are changing backend or frontend structure, or adding a module">

Two-process Tauri model. The **Rust backend** (`src-tauri/`) owns everything OS- and I/O-bound; the **React + TS frontend** (`src/`) renders the terminal and workspace UI. They communicate via Tauri `invoke` commands (frontend→backend) and Tauri event channels (backend→frontend, primarily the PTY output stream).

Backend modules in `src-tauri/src/` (all implemented as of v0.1):
- **PtyService** *(deep)* — pseudoterminal lifecycle: `open`/`write`/`resize`/`close` plus a per-handle output stream. Owns fork/exec, fd management, signal handling, clean teardown.
- **OscParser** *(deep, pure)* — stateful byte-stream parser: `push(bytes) → (passthrough_bytes, emitted_events)`. Recognizes OSC 9;9/99/777 completion sequences, forwards all other bytes unmodified, and handles sequences split across chunk boundaries. No I/O — trivially unit-testable with fixed byte fixtures.
- **NotificationService** — consumes parsed OSC events → libnotify (`notify-rust`). Debounced, idempotent.
- **SshManager** *(deep)* — PTY-backed shells over SSH using the local agent/keys; reuses PtyService's output-stream abstraction so local and remote panels look identical to the frontend.
- **WorkspaceStore** — persists workspace definitions (names, order, panel layout, working dirs, SSH targets) to `~/.config/umux`. Read on startup, written on change; a corrupted config falls back to defaults rather than crashing.
- **CommandBridge** — the Tauri `invoke` surface + event channel that exposes the above to the frontend and ferries PTY output to the renderer.

Frontend components in `src/` (implemented as of v0.1):
- **TerminalSurface** — wraps `xterm.js` per panel; attaches to a PTY handle's output stream and sends keystrokes back through CommandBridge.
- **PaneLayout** *(deep, pure)* — split state + geometry. v0.1 covers ≤2 panels; **v0.2.0 rewrites it for unlimited panels** (tree of splits, per-panel minimum sizes). Since the #37 rework each **tab** owns one tree (workspaces hold tabs, tabs split into panels). Testable without a live terminal.
- **WorkspaceShell** — workspace switcher (list + create/rename/delete/close).
- **SshConnectDialog** — SSH target entry/selection.

Key data flows (design these against):
- **Keystrokes:** xterm.js → CommandBridge → `PtyService.write` → PTY.
- **Output:** PTY → PtyService stream → OscParser (inspect, never alter) → CommandBridge event → xterm.js; in parallel, parsed notification events → NotificationService → desktop.
- **Persistence:** WorkspaceStore writes on workspace/panel/layout changes.

The modules marked *(deep)* are intended to have small interfaces hiding large, OS-specific implementations, and to be unit-testable in isolation. Preserve those interfaces when implementing.

</important>

<important if="you are building or changing any feature">

- Completion detection relies **solely on OSC escape sequences** — no process polling or output pattern matching.
- **Normal terminal output must be byte-identical** whether or not the OSC parser is active (OscParser only passes bytes through and extracts events; it never mutates terminal output).
- Out of scope on `main`: browser integration, git integration, custom theming, cross-machine sync. Plugins are Beyond the Ecosystem; the background session server is **v1.7.0 (umux Storestation)**; mobile (the Android NativeApp; iOS via the PWA) and remote access live in the Ecosystem on the `development` branch (see PRD Roadmap).
- Every interactive element ships with spring press feedback from day one (story #101).

</important>

<important if="you are changing platform-specific code or packaging">

- **Platforms:** Linux (Ubuntu/Wayland is the reference), Windows 10+, macOS 11+ (universal binary). X11 sessions untested. Windows/macOS builds land at v1.0.0.
- **Zero-cost policy:** builds stay unsigned (no paid certificates); Gatekeeper/SmartScreen first-run workarounds are documented in the README.

</important>

<important if="you are changing panels, tabs, or the sidebar">

- **Panels:** unlimited per workspace (decided Aug 2026 — supersedes the original two-panel cap). PaneLayout enforces a sensible per-panel minimum. **Tabs:** terminal windows inside a workspace (issue #37 rework, Adam's correction — tabs are NOT workspaces); agent-status chips stay on the workspace rows in the sidebar, never on tabs.

</important>

<important if="you are changing Storestation, the daemon, session replay, or PTY ids">

- **Replay is a reconstruction, not verbatim history** — the daemon's scrollback replay realigns its window to escape-sequence boundaries (#115) and strips terminal-interrogation sequences (#120, `session_core::queries`, wired in `registry.rs::subscribe`): a fresh xterm ANSWERED replayed DA/DSR/CPR/DECRQM/XTGETTCAP/OSC-`?` probes into the live shell — the `1;2c1;2c…` / `11;rgb:…` macOS restart garbage, one more echo per reattach. The LIVE stream (ring capture, subscriber fan-out) stays byte-identical. The filter lives in the **daemon binary**: the version gate never replaces a same-version daemon, so testing replay changes needs `cargo build --workspace` (dev otherwise connects to the old installed daemon) **plus `umux-storestation stop`** (kills sessions; echo already recorded in old rings as plain text cannot be filtered — only fresh sessions are clean).
- **Daemon sessions' app ids start at 2³¹** (`DAEMON_APP_ID_BASE`, #120): in-process PtyService and the daemon id map both minted from 0 on the shared `pty_output` channel, so a mixed-backend moment (boot fallback while the daemon is unreachable, a wedged daemon that recovers) made two panels share one numeric id — history in the wrong tab, another panel's folder name, crossed keystrokes. SSH dodged the same class with its own event channel; daemon panels must stay on the disjoint range.
- Core Session (timed awake) is macOS only; Windows and Linux keep only the Core (Always-On) switch.

</important>

<important if="you are changing notifications or the Livebar">

- **Notifications are stable on Linux** — don't change their behavior; only verify portability to Windows/macOS.
- **macOS notifications split bundled/dev (#68 + #119):** the bundled .app posts through UNUserNotificationCenter via `mac-notification-sys` (a direct dep; the delegate is the ONLY way to learn WHICH notification was clicked — the plugin doesn't expose it), attributed as umux, with the click payload → `notification_activated` → shell navigation; osascript is its delivery fallback. The **unbundled dev binary posts through osascript** (always arrives, no click payload — banners can't carry one). UNUserNotificationCenter from a dev process is dead on this machine: spoofing `com.umux.app` swallowed every post and spoofing `com.apple.Terminal` delivered nothing (2026-10-26) — don't "simplify" the dev/bundled split away.
- macOS Livebar is one `NSStatusItem` + popover, no tray menu; the surface must be kept in `STATE`, AppKit does not retain it. Installed builds write no logs.

</important>

<important if="you are bumping a version or releasing">

- Workspace member crate versions move with the app version; CI builds with `--locked`.

</important>

<important if="you are explaining work or next steps to the user">

The product owner (Adam) does not write code; implementation is done by Claude Code, with Adam reviewing output and testing locally on Ubuntu/Wayland. Keep explanations and next-steps step-by-step and beginner-friendly, and frame acceptance against Adam actually running the app on his machine.

</important>

<important if="you are changing anything under `landing/`">

**Adam accepts before it goes live.** Every push to `main` that touches `landing/` publishes it. Show him a local preview first and push only after his explicit OK.

**Today:** `landing/` is static HTML (preview: `npx serve landing`).

**v2.7.0** (not built yet, see `plans/umux-v2.7.0-prd.md`): Vite + React with Creu components, native and unmodified, mono via Creu color tokens, pre-rendered at build. Main site plus a Terminal/CLI site, docs at `/docs`. No page statistics. No mention of telemetry. At release the Cloudflare Pages build settings change together with the merge.

</important>

<important if="you are adding dependencies or touching licences">

- umux is Apache 2.0 (the PO is switching from MIT). `landing/` is GPL-3.0-or-later because Creu is GPL. Don't move Creu or landing code into the app.

</important>

<important if="you are writing public posts or release content (WRITES)">

Content (content-update/content-launch) dla umux zapisuje do **`writes-content/` w root repo** (untracked, w `.gitignore`; wg globalnej reguły WRITES 2026-11-13; posty od launchu 2026-08-28 przez v1.8.0 siedzą tam i dalej — stara notka `~/Documents/umux/CrystalPlatforms-umux/` jest martwa: repo przeniesione 2026-11-13 do `~/Documents/projects/umux/`, stary folder `~/Documents/umux` nie istnieje). **Katalog podawać ręcznie** (2026-10-27: skrypt content-dir.sh wyprowadza slug `CrystalPlatforms--umux` z podwójnym myślnikiem z remote, tworzy duplikat i nie znajduje historii; `WRITES_CONTENT_DIR` brak w `.zshrc`). Kanały i konwencje głosu prowadzi ledger `story.md` w tym katalogu (m.in.: zero CI/testów/liczb repo w postach; linki tylko w 2. poście wątku x+bsky, devto na końcu, substack bez linków; kanały: x.md EN wątek, bsky.md EN dużo podpostów ≤300 znaków, devto.md, substack.md — LinkedIn/Facebook NIE).

</important>
