// #89 (v1.7.0 phase 7): the login-time daemon launcher (Run key /
// LaunchAgent / systemd unit) — pure artifact generators + per-OS install.
pub mod autostart;
pub mod cmux_import;
// #124 (v1.8.0): the app's socket gateway — probe/bind/release loop and
// the live-state bridge to the frontend.
pub mod gateway_service;
pub mod git_branch;
// v2.1.0 (#66): the herdr importer's read-only source bridge — herdr's
// session file's contents handed to the wizard as strings, never written.
pub mod herdr_import;
// v2.0.0 (#147): the umux Livebar backend — tray/menu-bar icon, the native
// menu mirror of the agent stream (coalesced rebuilds), and the panel
// window's lifecycle.
pub mod livebar;
#[cfg(target_os = "macos")]
pub mod livebar_macos;
pub mod listening_ports;
pub mod notification_service;
pub mod osc_parser;
pub mod pty_debug;
pub mod pty_service;
pub mod session_driver;
pub mod shell_probe;
pub mod ssh_manager;
pub mod updater_probe;

// The workspace/settings store (model, WorkspaceStore, SettingsStore, config
// paths) is shared library code since #58: StoreCore (`store_core` crate)
// owns it so the upcoming `umux` CLI can write the same files through the
// same implementation. The app just consumes it here.
use store_core::paths::{config_dir, config_path, legacy_config_dir, migrate_legacy_config, reset_store_files, settings_path};
use store_core::settings_store::{settings_fallback_warning, Settings, SettingsStore};
use store_core::workspace_store::{fallback_warning, Group, Workspace, WorkspaceData, WorkspaceStore};

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use notification_service::{NotificationService, Notifier, PanelOrigin};
use osc_parser::OscParser;
use session_driver::{RouterDriver, SessionCore};
use ssh_manager::parse_ssh_target;

// The SessionCore seam (#85, v1.7.0 phase 3): every session-touching
// command routes through the driver trait; the engine lives only behind
// session_driver (the in-process impl today). The pty_service module stays
// as the re-export path the rest of the crate uses for its pure helpers
// (process_name below); the ENGINE types are not touched outside the driver.
use pty_service::process_name;

/// The app-wide notification mute flag. One instance is created in `run()` and
/// shared (via Arc) with every panel's NotificationService, so a single toggle
/// silences notifications across the whole app. `false` = audible (default).
type MuteFlag = Arc<AtomicBool>;

/// The panels the user is currently LOOKING at, as backend handle ids
/// (v2.1.0 PO round 6). The frontend derives the set with the unread-glow
/// rule (377e9d0: the leaves of the ACTIVE tab of the ACTIVE workspace while
/// the window is focused; empty otherwise) and publishes the corresponding
/// handle ids through `set_viewed_panels`; the PTY/SSH poster threads consult
/// it at completion time and skip the desktop notification for an on-screen
/// panel. An EMPTY set — an unfocused/minimized window, or nothing open —
/// suppresses nothing, so background completions always fire. Local PTY ids
/// and SSH ids are DISJOINT id spaces (SshManager mints its own from 0), so
/// they are two lists behind one lock: one flat set could cross-suppress a
/// completion in SSH panel 3 because local panel 3 is on screen.
#[derive(Default)]
struct ViewedPanels {
    ids: Mutex<ViewedIds>,
}

#[derive(Default)]
struct ViewedIds {
    local: HashSet<u32>,
    remote: HashSet<u32>,
}

/// Shared handle to the viewed-panels snapshot, managed in `run()` and cloned
/// into every poster thread — the same sharing pattern as MuteFlag.
type ViewedFlag = Arc<ViewedPanels>;

impl ViewedPanels {
    /// Replace BOTH lists atomically (the frontend always publishes the full
    /// snapshot — later calls replace, never merge).
    fn set(&self, local: Vec<u32>, remote: Vec<u32>) {
        let mut ids = self.ids.lock().unwrap_or_else(PoisonError::into_inner);
        ids.local = local.into_iter().collect();
        ids.remote = remote.into_iter().collect();
    }

    /// Whether handle `id` (from the remote or the local id space) is on
    /// screen right now. A poisoned lock must never wedge the gate in either
    /// direction, so the guard is recovered rather than unwrapped.
    fn is_viewed(&self, remote: bool, id: u32) -> bool {
        let ids = self.ids.lock().unwrap_or_else(PoisonError::into_inner);
        if remote {
            ids.remote.contains(&id)
        } else {
            ids.local.contains(&id)
        }
    }
}

/// One chunk of PTY output, ferried to the renderer over the `pty_output` event.
/// `data` is base64-encoded raw bytes; the frontend decodes it into a
/// `Uint8Array`. Base64 replaced the original JSON number array (perf audit
/// 2026-09-05): a 4 KB chunk is ~5.4 KB of base64 vs ~15 KB of
/// `[12,34,...]` text, and decoding is far cheaper than parsing a huge array —
/// this path runs for EVERY PTY chunk on EVERY open panel.
#[derive(Serialize, Clone)]
struct PtyOutputPayload {
    id: u32,
    data: String,
}

/// Encode raw PTY bytes for the wire (see PtyOutputPayload).
fn encode_payload(data: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(data)
}

/// Notifies the renderer that an SSH session ended. `error` is a clear,
/// user-readable connection-failure message when ssh exited with a failure code
/// (255), or `None` for a clean / remote-command exit — so the frontend can show
/// a diagnostic for a dead connection instead of leaving a blank, hung panel
/// (Phase 16 / Issue #17, AC1 + AC2).
#[derive(Serialize, Clone)]
struct SshExitPayload {
    id: u32,
    error: Option<String>,
}

/// Per-panel completion signal for the renderer (v0.2 Phase 2 / #26). Emitted
/// when the OSC parser surfaces completion event(s) in a PTY/SSH output chunk,
/// so the frontend's per-panel status machine can flip that panel to
/// needs-attention. Carries only the panel id — the desktop notification (with
/// its title/body) is fired separately and unchanged; the two channels are
/// independent (muting notifications must NOT mute the status dot).
#[derive(Serialize, Clone)]
struct PanelSignalPayload {
    id: u32,
}

/// One ConEmu-style cwd report (`OSC 9;9;<path>`) surfaced by the OSC parser
/// from a panel's output stream (quickupdate 2026-09-13, the Windows
/// live-folder fix): the shell's prompt hook announces the shell's current
/// directory on every prompt render, and the frontend folds it into the
/// panel's workingDirectory — instant sidebar folder lines / branch labels
/// without waiting for the next periodic snapshot. Emitted for local AND SSH
/// panels; the frontend ignores reports from SSH panels (a remote path is not
/// a local workingDirectory).
#[derive(Serialize, Clone)]
struct PtyCwdPayload {
    id: u32,
    cwd: String,
}

#[tauri::command]
async fn pty_open(
    app: AppHandle,
    mute: State<'_, MuteFlag>,
    viewed: State<'_, ViewedFlag>,
    last: State<'_, LastNotificationPayload>,
    shell: Option<String>,
    cwd: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    label: Option<String>,
    // Phase-4 rebind ids (issue #86): which workspace/tab/panel this
    // surface belongs to, so a Storestation-owned session can be found
    // again after a relaunch. Absent on older callers — always Optional.
    workspace_id: Option<String>,
    tab_id: Option<String>,
    panel_id: Option<String>,
) -> Result<u32, String> {
    // Default to the user's $SHELL, falling back to /bin/sh; an explicit
    // `shell` override (from a future WorkspaceStore config) wins.
    let shell = resolve_shell(shell.as_deref());
    // A cwd from the session snapshot (v0.2 Phase 5 / #29) when it still
    // exists; otherwise the app's current dir (v0.1 behavior).
    let cwd = resolve_cwd(cwd.as_deref());

    // Open the PTY at the renderer's measured size from the very first moment.
    // If the frontend hasn't measured yet (or sends nothing), fall back to
    // 80x24 — but the normal path forwards the real cols/rows so the shell's
    // idea of the line width matches xterm immediately. Without this the PTY
    // opens at 80x24 and the first `fit()` doesn't change xterm's size (so
    // `onResize` never fires, `pty_resize` never lands), leaving the shell and
    // xterm disagreed about width — long lines overwrite the prompt and
    // backspace scrambles the line.
    let cols = cols.unwrap_or(80);
    let rows = rows.unwrap_or(24);

    let params = session_driver::PtyOpenParams {
        shell,
        cwd,
        cols,
        rows,
        workspace_id,
        tab_id,
        panel_id,
    };
    // The whole open runs on the blocking pool (#122, macOS restart freeze):
    // a daemon-backed panel open is a connect plus three socket round-trips,
    // each bounded by SECONDS (connect 3 s, request 10 s). As a SYNC command
    // every one of those bounds landed on the main/UI thread — a slow or
    // dropped daemon answer froze the whole window right at the relaunch
    // rebind, panel after panel. Order across panels was never significant
    // (per-panel open_slots serializes a panel's own concurrent mounts), so
    // the concurrency is safe; the frontend's invoke contract is unchanged.
    let (id, rx) = {
        let state_app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            state_app
                .state::<RouterDriver>()
                .pty_open(&params)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| format!("pty_open worker failed: {e}"))?
    }?;

    // Drain the PTY's output channel on its own thread and forward each chunk
    // to the renderer. The channel disconnects (loop ends) when the PTY closes.
    //
    // Each chunk is first fed through the OSC parser: recognized completion
    // sequences are turned into a desktop notification (labeled with this
    // panel's origin), and the remaining bytes — everything the terminal should
    // actually see — are emitted as `pty_output`. Because the parser only
    // extracts events and passes other bytes through untouched, normal terminal
    // output is byte-identical whether or not a notification sequence appears.
    let emit_app = app.clone();
    let origin = PanelOrigin {
        workspace: None,
        panel: label,
    };
    // Clone the app-wide mute flag into this panel's service so the
    // `set_notifications_muted` command (which flips the shared flag) is observed
    // live by every panel's notification thread.
    let mute_flag = Arc::clone(&mute);
    // v2.1.0 PO round 6: the viewed-panels snapshot travels with the thread the
    // same way — the `set_viewed_panels` command replaces it live, and this
    // thread reads it per chunk at the notification-decision moment.
    let viewed_flag = Arc::clone(&viewed);
    // #117: the thread announces posts by remembering the payload, so a real
    // Windows banner click (toast-activated relaunch) can navigate to it.
    let last_posted = last.inner().clone();
    // Opt-in pipeline diagnostics (issue #75 hunt): when the flag file exists,
    // every passthrough chunk leaves one numbers-only line (byte count, running
    // total, hex prefix — never terminal content) in pty-debug.log. The gate is
    // re-read per chunk, so dropping the file stops the dump immediately.
    std::thread::spawn(move || {
        let mut parser = OscParser::new();
        let service = NotificationService::with_mute(
            platform_notifier(&emit_app),
            Some("umux".to_string()),
            mute_flag,
        );
        let mut debug_total: u64 = 0;
        while let Ok(bytes) = rx.recv() {
            // v2.1.0 PO round 6: read per chunk — the viewed set moves under us
            // (tab switches, focus loss), and the decision belongs to NOW.
            // A panel the user is looking at (window focused + its tab on
            // screen) skips ONLY the desktop notification; the status signal
            // and the byte stream below are untouched.
            let suppress = viewed_flag.is_viewed(false, id);
            let result = process_pty_chunk(&mut parser, &service, &origin, id, suppress, &bytes);
            let debug_dir = config_dir();
            if pty_debug::enabled(&debug_dir) {
                debug_total += result.passthrough.len() as u64;
                pty_debug::append(
                    &debug_dir,
                    &pty_debug::chunk_line(id, debug_total, result.passthrough.len(), &result.passthrough),
                    pty_debug::max_log_bytes(),
                );
            }
            if let Some(cwd) = &result.cwd_report {
                // Shell-announced cwd (quickupdate 2026-09-13): instant sidebar
                // folder updates, ahead of the periodic snapshot.
                let _ = emit_app.emit("pty_cwd", PtyCwdPayload { id, cwd: cwd.clone() });
            }
            if !result.events.is_empty() {
                // Completion signal first, then the surviving output bytes: the
                // frontend status machine's grace window expects a TUI's
                // trailing redraw to land right AFTER its completion signal.
                let _ = emit_app.emit("pty_completion", PanelSignalPayload { id });
                // Announce the post for click-to-navigate (#76 follow-up): only
                // REAL banners may ever navigate — a muted ping must not look
                // posted (a viewed-panel-suppressed ping neither — same rule,
                // v2.1.0 PO round 6). (#117: the remembered payload is what a
                // Windows toast click resolves to.)
                if !service.is_muted() && !suppress {
                    let payload = serde_json::json!({ "kind": "completion", "ptyId": id }).to_string();
                    last_posted.set(&payload);
                    let _ = emit_app.emit("notification_posted", payload);
                }
            }
            if !result.passthrough.is_empty() {
                let _ = emit_app.emit(
                    "pty_output",
                    PtyOutputPayload { id, data: encode_payload(&result.passthrough) },
                );
            }
        }
    });

    Ok(id)
}

#[tauri::command]
fn pty_write(driver: State<'_, RouterDriver>, id: u32, data: String) -> Result<(), String> {
    let debug_dir = config_dir();
    if pty_debug::enabled(&debug_dir) {
        pty_debug::append(&debug_dir, &pty_debug::input_line(id, data.len()), pty_debug::max_log_bytes());
    }
    driver
        .pty_write(id, data.as_bytes())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_resize(driver: State<'_, RouterDriver>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    driver.pty_resize(id, cols, rows).map_err(|e| e.to_string())
}

#[tauri::command]
fn pty_close(driver: State<'_, RouterDriver>, id: u32) -> Result<(), String> {
    driver.pty_close(id);
    Ok(())
}

/// The Sleep action's OS half (v2.1.0 PO round 2): freeze a panel's processes
/// (Unix SIGSTOP on the terminal's foreground group / Windows NtSuspendProcess
/// over the shell's descendant tree). The bool answers "suspended at the
/// process level": `false` means this panel's backend cannot suspend (a
/// Storestation daemon session — the protocol has no sleep op — or a remote
/// panel), and the UI applies its own freeze fallback instead.
#[tauri::command]
fn pty_suspend(driver: State<'_, RouterDriver>, id: u32) -> Result<bool, String> {
    driver.pty_suspend(id).map_err(|e| e.to_string())
}

/// Wake — the Sleep undo. `true` when the panel is running again (or never
/// was OS-suspended: the soft-frozen panels resume UI-side only).
#[tauri::command]
fn pty_resume(driver: State<'_, RouterDriver>, id: u32) -> Result<bool, String> {
    driver.pty_resume(id).map_err(|e| e.to_string())
}

/// Opt-in pipeline diagnostics (issue #75 hunt): the frontend periodically
/// reports how many characters a panel's DOM currently holds. Numbers only —
/// no terminal content ever crosses this boundary. Logged only while the
/// `debug-pty.flag` file exists, so a normal install does zero work here
/// (the frontend calls this unconditionally; the backend is the gate).
#[tauri::command]
fn pty_debug_paint(
    id: u32,
    chars: usize,
    visible: usize,
    cols: u16,
    rows: u16,
    box_w: u32,
    box_h: u32,
    fit_ran: u32,
    fit_skipped: u32,
    // #143 render-layer telemetry: the cell size the renderer measured, the
    // device pixel ratio it measured under, and the active renderer. All
    // optional — older frontends omit them and the line prints `?`.
    cell_w: Option<f32>,
    cell_h: Option<f32>,
    dpr: Option<f32>,
    renderer: Option<String>,
) -> Result<(), String> {
    let dir = config_dir();
    if pty_debug::enabled(&dir) {
        let render = pty_debug::PaintRender {
            cell_w,
            cell_h,
            dpr,
            renderer: renderer.as_deref(),
        };
        pty_debug::append(
            &dir,
            &pty_debug::paint_line(id, chars, visible, cols, rows, box_w, box_h, fit_ran, fit_skipped, render),
            pty_debug::max_log_bytes(),
        );
    }
    Ok(())
}

/// v0.2 Phase 4 / #28 — is a live process (not the idle shell) running in
/// this local panel? Every close path (X button, Ctrl+Shift+W, workspace
/// close) asks this BEFORE tearing a panel down; `true` means the frontend
/// must confirm with the user first. SSH panels have no equivalent: the local
/// `ssh` client is always the foreground group while connected, and the
/// remote side is opaque (OSC-only, no polling), so they close without asking.
#[tauri::command]
fn pty_is_busy(driver: State<'_, RouterDriver>, id: u32) -> Result<bool, String> {
    Ok(driver.pty_is_busy(id))
}

// --- Session snapshot support (v0.2 Phase 5 / #29) ---------------------------
//
// The frontend owns the panelId(leaf)↔ptyId mapping (each TerminalSurface
// reports its handle via onOpened); the backend owns the OS. One command
// reads every live local shell's cwd in a single invoke so the frontend can
// merge them into workspaces.json before persisting a layout change or
// quitting. Remote panels are not queried — the remote cwd is not visible
// locally (OSC-only policy), so their snapshot keeps just the ssh target.

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CwdQuery {
    panel_id: String,
    pty_id: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CwdAnswer {
    panel_id: String,
    cwd: Option<String>,
}

// PERF (audit 2026-09-05): async — cwd reads are OS calls (on macOS a whole
// `lsof` spawn) and must never run on the UI thread. State is fetched from the
// AppHandle inside the worker thread: `State<'_, T>` cannot cross into a
// `'static` closure, but `app.state::<T>()` works from any thread.
#[tauri::command]
async fn panel_cwds(
    app: AppHandle,
    panels: Vec<CwdQuery>,
) -> Result<Vec<CwdAnswer>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let driver = app.state::<RouterDriver>();
        Ok(panels
            .into_iter()
            .map(|q| {
                let cwd = driver
                    .pty_cwd(q.pty_id)
                    .map(|p| p.to_string_lossy().into_owned());
                CwdAnswer {
                    panel_id: q.panel_id,
                    cwd,
                }
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

// --- Agent-status presence (model v2, HITL 2026-08-25) ------------------------
//
// The renderer polls this every couple of seconds: one invoke returns the
// foreground program NAME per local panel, which the frontend matches
// against known AI-CLI names (src/aiCli.ts) to drive the "opened and
// waiting -> needs-attention / exited -> idle" half of the status model.
// Reuses CwdQuery's wire shape ({panelId, ptyId}); remote (SSH) panels are
// not polled — the local foreground program is always the ssh client, which
// says nothing about the remote side (OSC-only there, as ever).

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PanelProcessAnswer {
    panel_id: String,
    process: Option<String>,
}

// PERF (audit 2026-09-05): this runs every ~2 s for every local panel. It used
// to be a SYNC command — Tauri runs those on the UI thread — that held the
// global PTY mutex while naming each pid, and naming on Windows spawned
// `tasklist.exe` (100–500 ms per call!). Net effect: the whole UI froze every
// two seconds and keystrokes stalled behind the scan. Now: pids resolve under
// a short lock, naming happens off-thread via the native API (pty_service::
// process_name), and the command is async so the UI thread is never involved.
#[tauri::command]
async fn panel_processes(
    driver: State<'_, RouterDriver>,
    panels: Vec<CwdQuery>,
) -> Result<Vec<PanelProcessAnswer>, String> {
    // Under the lock: only the cheap part — which pid owns each panel's fg.
    let resolved: Vec<(String, Option<u32>)> = panels
        .into_iter()
        .map(|q| {
            let pid = driver.pty_foreground_pid(q.pty_id);
            (q.panel_id, pid)
        })
        .collect();
    // Off the lock (and off the UI thread): name each pid.
    tauri::async_runtime::spawn_blocking(move || {
        Ok(resolved
            .into_iter()
            .map(|(panel_id, pid)| PanelProcessAnswer {
                panel_id,
                process: pid.and_then(process_name),
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

// --- Splashscreen removal (quickupdate 2026-11-18) ---------------------------
//
// The splash window (and its fixed 2 s beat) is gone: the main window is
// visible from process start, so the app simply appears as soon as the OS
// paints it. The frontend boot (workspaces + settings) still completes
// before the first panel mounts — that ordering never depended on the
// splash, only on the boot effect's own sequencing.

/// Window-geometry persistence flags (quickupdate 2026-09-18): size, position
/// and maximized restore at window creation. FULLSCREEN is platform-split
/// since the invisible-window HITL (2026-11-19, macOS): restoring fullscreen
/// onto a window that is visible from process start happens before anything
/// can show, and macOS leaves that window off every Space (the process runs,
/// no window anywhere, single-instance swallows every relaunch). On macOS the
/// fullscreen state is therefore session-local: never saved, never restored.
/// Windows and Linux keep the plain restore.
fn window_state_flags() -> tauri_plugin_window_state::StateFlags {
    let flags = tauri_plugin_window_state::StateFlags::SIZE
        | tauri_plugin_window_state::StateFlags::POSITION
        | tauri_plugin_window_state::StateFlags::MAXIMIZED;
    #[cfg(not(target_os = "macos"))]
    let flags = flags | tauri_plugin_window_state::StateFlags::FULLSCREEN;
    flags
}

// --- Sidebar tab metadata: git branch (v1.0 Phase 14 / #41) -------------------
//
// One read-only batch query answers the branch label for every tab row at
// once: input is the list of DIRECTORIES to resolve (each tab's focused
// panel's starting workingDirectory, computed by the frontend), output echoes
// each directory back with its resolved label — a branch name or a short
// detached-HEAD sha, or None when no repository is present (the UI then shows
// nothing; this command can never fail). Parsing happens straight from `.git`
// in git_branch::resolve_branch — no `git` binary is spawned (plan decision,
// 2026-08-26). Refresh is PULL-ONLY on frontend UI events (tab set change /
// focus change / configured directory change) — there is deliberately no
// timer and no filesystem watching.

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GitBranchAnswer {
    dir: String,
    branch: Option<String>,
}

// PERF (audit 2026-09-05): async — each dir means `.git` file reads (slow
// under real-time antivirus); the UI thread must never wait on disk.
#[tauri::command]
async fn git_branches(dirs: Vec<String>) -> Result<Vec<GitBranchAnswer>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(dirs
            .into_iter()
            .map(|dir| GitBranchAnswer {
                branch: git_branch::resolve_branch(std::path::Path::new(&dir)),
                dir,
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

// --- Sidebar tab metadata: listening ports (v1.0 Phase 15 / #42) --------------
//
// One batch query answers "which TCP ports does this TAB listen on?" for
// every hovered tab at once: input is the tab id plus its LOCAL panel PTY
// handles (the frontend knows the local/ssh split — SSH panels are skipped,
// same reasoning as panel_processes: the local process is always just the
// ssh client and says nothing about remote listeners). The backend maps each
// handle to its shell pid, snapshots the OS socket tables + process tree ONCE
// per invoke, and matches each tab's trees against that one snapshot (so a
// multi-tab hover can never mix two different moments). Refresh is PULL-ONLY
// on tab hover — no timer, no background work while nothing is hovered.
// Ports are ascending + deduplicated by number; an empty list means the UI's
// explicit "No listening ports" state. Total failure policy: a vanished shell
// or unreadable socket table yields empty ports, never an invoke error.

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TabPortsQuery {
    tab_id: String,
    pty_ids: Vec<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TabPortsAnswer {
    tab_id: String,
    ports: Vec<u16>,
}

// PERF (audit 2026-09-05): the socket tables come from `netstat -ano` on
// Windows (hundreds of ms) and the old sync version held the global PTY mutex
// WHILE running it — every keystroke stalled behind a tab hover. Now the lock
// only collects child pids; the scan runs off-thread.
#[tauri::command]
async fn tab_ports(
    driver: State<'_, RouterDriver>,
    tabs: Vec<TabPortsQuery>,
) -> Result<Vec<TabPortsAnswer>, String> {
    // Under the lock: just the pid roots per tab (cheap).
    let rooted: Vec<(String, Vec<u32>)> = tabs
        .into_iter()
        .map(|tab| {
            let roots: Vec<u32> = tab
                .pty_ids
                .iter()
                .filter_map(|id| driver.pty_child_pid(*id))
                .collect();
            (tab.tab_id, roots)
        })
        .collect();
    // Off the lock: the actual socket-table scan.
    tauri::async_runtime::spawn_blocking(move || {
        let listeners = listening_ports::listening_sockets();
        let edges = listening_ports::parent_edges();
        let matched: Vec<(String, Vec<u32>, Vec<u16>)> = rooted
            .into_iter()
            .map(|(tab_id, roots)| {
                let ports = listening_ports::aggregate_ports(&listeners, &edges, &roots);
                (tab_id, roots, ports)
            })
            .collect();
        // Numbers-only diagnostics (ports-on-Windows hunt, quickupdate
        // 2026-12-18): while the debug-pty flag exists, one line per tab_ports
        // call records the three inputs the match needs — resolved root pids,
        // the socket-table row count, the process-tree edge count — plus each
        // tab's answer. NO such line at all = the invoke never arrived (the
        // frontend short-circuits when a tab has no live local handles).
        let debug_dir = config_dir();
        if pty_debug::enabled(&debug_dir) {
            let detail = matched
                .iter()
                .map(|(tab_id, roots, ports)| format!("{tab_id} roots={roots:?} ports={ports:?}"))
                .collect::<Vec<_>>()
                .join(" | ");
            pty_debug::append(
                &debug_dir,
                &format!("[ports] listeners={} edges={} {detail}", listeners.len(), edges.len()),
                pty_debug::max_log_bytes(),
            );
        }
        Ok(matched
            .into_iter()
            .map(|(tab_id, _, ports)| TabPortsAnswer { tab_id, ports })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

// --- SSH panels (Phase 16 / Issue #17) ----------------------------------------
//
// Remote panels live in a separate `SshManager` (which owns its own PtyService),
// so they use a parallel command family — `ssh_open/write/resize/close` — and a
// separate `ssh_output` event. This is deliberate: the SshManager's PtyService
// mints its own ids from 0, so sharing the local `pty_output` channel would
// collide (local id 0 vs remote id 0). A parallel family keeps the two id
// spaces disjoint while giving remote panels the SAME shape (open → id; output
// event filtered by id; write/resize/close by id) so the frontend can treat
// them uniformly (AC3 parity).
//
// Synchronous errors (bad target string, empty host/user) come back as a
// rejected invoke whose string is already the friendly message produced by
// `parse_ssh_target` / `SshTarget::validate` (AC1). Async connection failures
// (ssh exits 255) are surfaced later via the `ssh_exit` event (Plaster 5).

#[tauri::command]
fn ssh_open(
    app: AppHandle,
    driver: State<'_, RouterDriver>,
    mute: State<'_, MuteFlag>,
    viewed: State<'_, ViewedFlag>,
    last: State<'_, LastNotificationPayload>,
    target: String,
    cols: Option<u16>,
    rows: Option<u16>,
    label: Option<String>,
) -> Result<u32, String> {
    // v1.0 Phase 9 / #33: SSH panels are Linux/macOS-only until v2.0. On
    // Windows the command answers with a clear, user-readable error instead
    // of spawning a session that may misbehave — the panel surfaces the
    // message (same path as any connection failure), never a hung blank
    // surface. There is no SSH entry point in the UI to hide: targets come
    // from hand-edited configs only.
    if cfg!(windows) {
        return Err("SSH panels are not supported on Windows yet — planned for v2.0. Remove the panel's sshTarget to make it local.".to_string());
    }
    let parsed = parse_ssh_target(&target).map_err(|e| e.to_string())?;
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    let cols = cols.unwrap_or(80);
    let rows = rows.unwrap_or(24);

    let (id, rx) = driver
        .ssh_open(&parsed, cwd, cols, rows)
        .map_err(|e| e.to_string())?;

    // Same output-stream wiring as a local panel: feed each chunk through the
    // OSC parser (completion sequences → notification) and emit the surviving
    // bytes as `ssh_output`. Because remote and local panels share this exact
    // treatment, a long-running task finishing over SSH fires the same desktop
    // notification as a local one (AC3 parity for the notification path too).
    let emit_app = app.clone();
    let origin = PanelOrigin {
        workspace: None,
        panel: label,
    };
    let mute_flag = Arc::clone(&mute);
    // v2.1.0 PO round 6: the viewed snapshot, from the REMOTE id space — the
    // same suppression a local panel gets (AC3 parity holds for the new gate).
    let viewed_flag = Arc::clone(&viewed);
    // #117: same post bookkeeping as a local panel's thread.
    let last_posted = last.inner().clone();
    let host = parsed.host.clone();
    std::thread::spawn(move || {
        let mut parser = OscParser::new();
        let service = NotificationService::with_mute(
            platform_notifier(&emit_app),
            Some("umux".to_string()),
            mute_flag,
        );
        while let Ok(bytes) = rx.recv() {
            // v2.1.0 PO round 6: same per-chunk viewed gate as a local panel,
            // answered from the REMOTE id space.
            let suppress = viewed_flag.is_viewed(true, id);
            let result = process_pty_chunk(&mut parser, &service, &origin, id, suppress, &bytes);
            if let Some(cwd) = &result.cwd_report {
                // A remote shell announcing ITS cwd. The frontend ignores cwd
                // reports for SSH panels (a remote path is not a local
                // workingDirectory) — this emission is future-proofing for the
                // SSH View's remote control, not live data today.
                let _ = emit_app.emit("ssh_cwd", PtyCwdPayload { id, cwd: cwd.clone() });
            }
            if !result.events.is_empty() {
                // Same per-panel completion signal as local panels (see the
                // pty_open thread) — remote status parity (#26).
                let _ = emit_app.emit("ssh_completion", PanelSignalPayload { id });
                // Same post announcement as local panels (click-to-navigate;
                // #117: remembered for the Windows toast-click path too) — and
                // the same viewed-panel suppression (a suppressed ping must
                // not look posted, v2.1.0 PO round 6).
                if !service.is_muted() && !suppress {
                    let payload = serde_json::json!({ "kind": "completion", "ptyId": id }).to_string();
                    last_posted.set(&payload);
                    let _ = emit_app.emit("notification_posted", payload);
                }
            }
            if !result.passthrough.is_empty() {
                let _ = emit_app.emit(
                    "ssh_output",
                    PtyOutputPayload { id, data: encode_payload(&result.passthrough) },
                );
            }
        }

        // The output stream ended (ssh exited). Poll its exit code and, if it's
        // a connection failure (255 / signal), emit a `ssh_exit` event carrying
        // a clear message so the frontend can show a diagnostic instead of a
        // dead, blank panel. A clean or remote-command exit yields error=None.
        let error = poll_ssh_exit(&emit_app, id, &host);
        let _ = emit_app.emit("ssh_exit", SshExitPayload { id, error });
    });

    Ok(id)
}

#[tauri::command]
fn ssh_write(driver: State<'_, RouterDriver>, id: u32, data: String) -> Result<(), String> {
    driver.ssh_write(id, data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn ssh_resize(driver: State<'_, RouterDriver>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    driver.ssh_resize(id, cols, rows).map_err(|e| e.to_string())
}

#[tauri::command]
fn ssh_close(driver: State<'_, RouterDriver>, id: u32) -> Result<(), String> {
    driver.ssh_close(id);
    Ok(())
}

/// Real `Notifier` — a thin adapter on the OS boundary. The spawn itself is
/// not unit-tested; its behavior is verified manually by Adam (Linux) and now
/// on macOS too. A failed spawn is logged but otherwise swallowed so a missing
/// notifier can never break the terminal stream.
///
/// Platform split (v0.2 Phase 2 / #26 HITL: "the notification never arrives"
/// on macOS — there is no notify-send there):
///  - Linux: unchanged v0.1 path — libnotify via the `notify-send` CLI. We
///    shell out rather than use the `notify-rust` D-Bus API because GNOME
///    silently drops banners from processes without a `.desktop` file (the
///    case during `tauri dev`), while `notify-send` is always shown.
///  - macOS: AppleScript `display notification` via the `osascript` CLI. This
///    works both for the unbundled `tauri dev` binary and the unsigned .app
///    bundle (UNUserNotificationCenter-based plugins can't post from an
///    unbundled dev process, and osascript needs no permission dance), which
///    keeps the zero-cost policy intact.
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
struct NativeNotifier {
    /// Needed to emit `notification_activated` when the user clicks the
    /// banner's action (click-to-navigate, #76 follow-up).
    app: AppHandle,
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl Notifier for NativeNotifier {
    fn show(&self, summary: &str, body: &str) {
        let result = std::process::Command::new("notify-send")
            .arg("--app-name=umux")
            .arg(summary)
            .arg(body)
            .output();
        match &result {
            Ok(out) if out.status.success() => {
                log::info!("[notify] dispatched: summary={summary:?} body={body:?}")
            }
            Ok(out) => log::error!(
                "[notify] notify-send exited {}: stderr={}",
                out.status,
                String::from_utf8_lossy(&out.stderr)
            ),
            Err(e) => log::error!("[notify] failed to spawn notify-send: {e}"),
        }
    }

    /// The real click path (#76 follow-up): the banner carries an "Open"
    /// action button; `--wait` keeps the notify-send process alive until the
    /// banner closes and prints the ACTIVATED action's id on stdout — "open"
    /// means the user clicked it, anything else (timeout, dismissed) means
    /// they didn't. The wait runs on a DETACHED thread: a banner can sit for
    /// many seconds and the caller (a PTY reader thread or an invoke) must
    /// never block on its lifetime.
    fn show_actionable(&self, summary: &str, body: &str, payload: &str) {
        let app = self.app.clone();
        let summary = summary.to_string();
        let body = body.to_string();
        let payload = payload.to_string();
        std::thread::spawn(move || {
            let result = std::process::Command::new("notify-send")
                .arg("--app-name=umux")
                .arg("--wait")
                .arg("--action=open=Open")
                .arg(&summary)
                .arg(&body)
                .output();
            let activated = match &result {
                Ok(out) => {
                    out.status.success()
                        && String::from_utf8_lossy(&out.stdout).trim() == "open"
                }
                Err(_) => false,
            };
            if activated {
                log::info!("[notify] action activated: payload={payload:?}");
                let _ = app.emit("notification_activated", payload);
            }
        });
    }
}

// macOS notifications (#68, click-to-navigate since #119): the BUNDLED app
// posts through UNUserNotificationCenter via mac-notification-sys — the same
// crate the notification plugin drives on macOS, used DIRECTLY because only
// its delegate exposes what the plugin does not: WHICH notification the user
// clicked. Attribution is the app's own bundle id (umux name + icon, the #68
// HITL check); on any delivery error we fall back to osascript, so a
// notification is never lost. The UNBUNDLED dev binary keeps the pre-#68
// behavior — straight to osascript: an unbundled process cannot post through
// UNUserNotificationCenter reliably (macOS HITL 2026-10-26: spoofing
// com.umux.app swallowed every post, spoofing com.apple.Terminal delivered
// nothing on this machine either), and osascript is the always-arrives path.
// osascript banners cannot carry click payloads, so a dev ping degrades to
// a plain notification — click-to-navigate verifies on the bundled build.
// The actionable path mirrors Linux's `notify-send --wait`: a detached
// thread waits for the user's response — clicking the banner or its "Open"
// action emits `notification_activated` with the EXACT payload; dismissing
// or ignoring never navigates.
#[cfg(target_os = "macos")]
fn is_bundled_app(exe: &std::path::Path) -> bool {
    exe.to_string_lossy().contains(".app/Contents/MacOS")
}

#[cfg(target_os = "macos")]
struct OsascriptNotifier;

#[cfg(target_os = "macos")]
impl Notifier for OsascriptNotifier {
    fn show(&self, summary: &str, body: &str) {
        let script = apple_notification_script(summary, body);
        let result = std::process::Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .output();
        match &result {
            Ok(out) if out.status.success() => {
                log::info!("[notify] dispatched: summary={summary:?} body={body:?}")
            }
            Ok(out) => log::error!(
                "[notify] osascript exited {}: stderr={}",
                out.status,
                String::from_utf8_lossy(&out.stderr)
            ),
            Err(e) => log::error!("[notify] failed to spawn osascript: {e}"),
        }
    }
}

/// The real macOS notifier (see the module comment above). Not unit-tested —
/// its behavior is Adam's HITL check on macOS (umux attribution; a click
/// navigates to the origin panel).
#[cfg(target_os = "macos")]
struct MacNotifier {
    app: AppHandle,
}

#[cfg(target_os = "macos")]
impl MacNotifier {
    fn new(app: AppHandle) -> Self {
        // The bundle identifier decides attribution ("umux", the umux
        // icon): set it ONCE, before the first post. Without it the
        // notification would attribute to Finder (the crate's default).
        static SET_APPLICATION: std::sync::Once = std::sync::Once::new();
        SET_APPLICATION.call_once(|| {
            let id = app.config().identifier.clone();
            if let Err(e) = mac_notification_sys::set_application(&id) {
                log::warn!("[notify] set_application({id}) failed: {e:?}");
            }
        });
        Self { app }
    }
}

#[cfg(target_os = "macos")]
impl Notifier for MacNotifier {
    fn show(&self, summary: &str, body: &str) {
        // Fire-and-forget: `asynchronous` returns as soon as the OS accepts
        // the post — the terminal-stream thread must never wait on delivery.
        let mut options = mac_notification_sys::Notification::new();
        options.asynchronous(true);
        match mac_notification_sys::send_notification(summary, None, body, Some(&options)) {
            Ok(_) => log::info!("[notify] dispatched (mac): summary={summary:?} body={body:?}"),
            Err(e) => {
                // Fallback, not failure: attribution is cosmetic, delivery is
                // the contract. osascript always works, so the ping arrives.
                log::warn!("[notify] mac post failed ({e:?}); falling back to osascript");
                OsascriptNotifier.show(summary, body);
            }
        }
    }

    /// Click-to-navigate (#119): the SAME native banner plus an "Open"
    /// action. The wait runs on a DETACHED thread — a ping can sit until
    /// the user deals with it, and the caller (a PTY reader thread or an
    /// invoke) must never block on its lifetime. Clicking the banner
    /// itself or the action both activate; a dismiss never does.
    fn show_actionable(&self, summary: &str, body: &str, payload: &str) {
        let app = self.app.clone();
        let summary = summary.to_string();
        let body = body.to_string();
        let payload = payload.to_string();
        std::thread::Builder::new()
            .name("umux-notify-click".into())
            .spawn(move || {
                let mut options = mac_notification_sys::Notification::new();
                options
                    .main_button(mac_notification_sys::MainButton::SingleAction("Open"))
                    .wait_for_click(true);
                let activated = match mac_notification_sys::send_notification(
                    &summary,
                    None,
                    &body,
                    Some(&options),
                ) {
                    Ok(resp) => matches!(
                        resp,
                        mac_notification_sys::NotificationResponse::Click
                            | mac_notification_sys::NotificationResponse::ActionButton(_)
                    ),
                    // A refused post must not eat the ping either — the
                    // fallback delivers a plain notification (no click
                    // payload; osascript banners cannot carry one).
                    Err(e) => {
                        log::warn!(
                            "[notify] mac post failed ({e:?}); falling back to osascript"
                        );
                        OsascriptNotifier.show(&summary, &body);
                        false
                    }
                };
                if activated {
                    log::info!("[notify] click activated: payload={payload:?}");
                    let _ = app.emit("notification_activated", payload);
                }
            })
            .expect("spawn the macOS notification click waiter");
    }
}

/// Build the AppleScript `display notification` statement for summary/body
/// (macOS notifier). AppleScript string literals escape backslash and
/// double-quote; the script travels as ONE argv element (no shell), so no
/// other quoting is needed. Pure — unit-tested with hostile input.
#[cfg(target_os = "macos")]
fn apple_notification_script(summary: &str, body: &str) -> String {
    fn esc(s: &str) -> String {
        s.replace('\\', "\\\\").replace('"', "\\\"")
    }
    format!(
        "display notification \"{}\" with title \"{}\"",
        esc(body),
        esc(summary)
    )
}

/// The Windows toast fallback for the notification banner (#118): posts a
/// native toast through the WinRT toast API driven by PowerShell — zero
/// extra crates, the same shell-out pattern as notify-send (Linux) and
/// osascript (macOS), keeping the zero-cost policy.
///
/// Since #118 the toast is NOT the primary Windows notification anymore:
/// its click is dead at the OS level on the Insider machine (both
/// -ToastActivated and umux-app:// — issue #118 evidence), so notifications
/// go to the umux-owned banner window (`AppBanner`) and this spawn runs
/// only when the banner window is missing or refuses. A seen toast with a
/// dead click still beats no notification at all.
#[cfg(target_os = "windows")]
fn spawn_toast_powershell(script: &str) {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let result = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    match &result {
        Ok(out) if out.status.success() => {
            log::info!("[notify] dispatched")
        }
        Ok(out) => log::error!(
            "[notify] powershell exited {}: stderr={}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        ),
        Err(e) => log::error!("[notify] failed to spawn powershell.exe: {e}"),
    }
}

/// The real banner shower (#118): delivers the notification to the hidden
/// `notification-banner` window — position it at the work area's
/// bottom-right, hand it the envelope, show it. Falls back to the native
/// toast when the window is missing or refuses, so a notification is never
/// lost. Thin adapter: the routing is unit-tested through `BannerNotifier`
/// with a recording fake; this struct is verified by HITL.
#[cfg(target_os = "windows")]
struct AppBanner {
    app: AppHandle,
}

#[cfg(target_os = "windows")]
impl AppBanner {
    fn new(app: AppHandle) -> Self {
        Self { app }
    }

    /// Deliver through the banner window. False = something refused (window
    /// missing, positioning/eval/show failed) — the caller falls back.
    fn show_via_window(&self, envelope: &str) -> bool {
        let Some(win) = self.app.get_webview_window("notification-banner") else {
            log::warn!("[banner] window missing; falling back to toast");
            return false;
        };
        // Physical pixels end to end: the work area is physical, and the
        // banner's fixed LOGICAL size is scaled by this monitor's factor.
        // A hidden window's current monitor can be flaky — fall back to the
        // primary before giving up (a toast fallback here would defeat the
        // whole banner).
        let monitor = match win
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| win.primary_monitor().ok().flatten())
        {
            Some(m) => m,
            None => {
                log::warn!("[banner] no monitor; falling back to toast");
                return false;
            }
        };
        let wa = monitor.work_area();
        let scale = win.scale_factor().unwrap_or(1.0);
        let banner = (
            (BANNER_LOGICAL_SIZE.0 * scale) as u32,
            (BANNER_LOGICAL_SIZE.1 * scale) as u32,
        );
        let (x, y) = banner_origin(
            (
                wa.position.x,
                wa.position.y,
                wa.size.width,
                wa.size.height,
            ),
            banner,
            (BANNER_MARGIN_PX * scale) as i32,
        );
        // Content FIRST (if the page is already up, the eval paints the new
        // text while the window is still hidden/off-position), then move,
        // then show. Nothing here can steal focus: the window is
        // focusable(false), so showing it never activates it (#118 AC4).
        let delivered = win
            .eval(&format!("window.__umuxBannerShow({envelope});"))
            .is_ok()
            && win.set_position(tauri::PhysicalPosition::new(x, y)).is_ok()
            && win.show().is_ok();
        if !delivered {
            log::warn!("[banner] deliver failed; falling back to toast");
        }
        delivered
    }
}

#[cfg(target_os = "windows")]
impl BannerShow for AppBanner {
    fn show_banner(&self, summary: &str, body: &str, payload: Option<&str>) {
        // The pending envelope is stored BEFORE anything else: the page's
        // on-mount pull (`banner_take_pending`) must see this request even
        // if the eval below races the page load.
        let envelope = self.app.state::<PendingBannerRequest>().set(summary, body, payload);
        if !self.show_via_window(&envelope) {
            let aumid = self.app.config().identifier.clone();
            let script = windows_toast_script(summary, body, &aumid, None);
            spawn_toast_powershell(&script);
        }
    }
}

/// Build the PowerShell statement that posts a ToastText02 toast with
/// summary/body (Windows notifier). Text goes in through CreateTextNode —
/// the XML DOM API escapes content itself — so the ONLY quoting layer is the
/// PowerShell single-quoted literal (a literal ' doubles up). The script
/// travels as ONE argv element (`-Command <script>`), never through a
/// shell. `aumid` is the app's REGISTERED AppUserModelID (#117 follow-up):
/// a banner click activates the app only when the toast's AUMID matches the
/// installed Start Menu shortcut — the old hardcoded 'umux' matched the
/// installed `com.umux.app` nowhere, so clicks did nothing. Pure — same
/// testability contract as apple_notification_script.
#[cfg(target_os = "windows")]
fn windows_toast_script(summary: &str, body: &str, aumid: &str, launch: Option<&str>) -> String {
    fn ps(s: &str) -> String {
        format!("'{}'", s.replace('\'', "''"))
    }
    // activationType="protocol" + launch (#117 follow-up): the click makes
    // the OS open the `umux-app://` URL — the scheme's HKCU handler (self-
    // registered at startup) launches umux with the URL as an argument, and
    // single-instance hands it to the running instance. A matching AUMID
    // alone never launches the exe on click (proven live 2026-10-22).
    let activate = launch.map(|url| {
        format!(
            "$t.DocumentElement.SetAttribute('activationType','protocol'); \
             $t.DocumentElement.SetAttribute('launch',{}); ",
            ps(url)
        )
    });
    format!(
        "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]> $null; \
         $t=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); \
         $x=$t.GetElementsByTagName('text'); \
         {}\
         $null=$x.Item(0).AppendChild($t.CreateTextNode({})); \
         $null=$x.Item(1).AppendChild($t.CreateTextNode({})); \
         [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier({}).Show([Windows.UI.Notifications.ToastNotification]::new($t))",
        activate.unwrap_or_default(),
        ps(summary),
        ps(body),
        ps(aumid)
    )
}

/// --- #118: the umux-owned Windows notification banner ---------------------
///
/// The native toast's click is dead at the OS level on Win11 Insider 26300
/// (both -ToastActivated and umux-app:// — issue #118 evidence), so on
/// Windows the notifier shows an umux-owned banner WINDOW instead (like
/// Steam/Discord toasts): borderless, always-on-top, bottom-right of the
/// work area, focusable(false) so APPEARING never steals focus (a click
/// still lands — WS_EX_NOACTIVATE windows receive mouse input). macOS keeps
/// its native notifications (with click-to-navigate since #119) and Linux
/// its native ones untouched.
///
/// `BannerShow` is the system boundary (same shape as `Notifier`): the
/// behaviorally interesting routing is unit-tested with a recording fake;
/// the real `AppBanner` (window find/position/show + toast fallback) is a
/// thin adapter, verified by HITL.
#[cfg(any(target_os = "windows", test))]
pub(crate) trait BannerShow: Send {
    /// Show the banner. `payload` is the notification's raw navigation
    /// payload; None for the payload-less plain show path (nothing to
    /// navigate to on click).
    fn show_banner(&self, summary: &str, body: &str, payload: Option<&str>);
}

/// The Windows `Notifier`: every notification (plain or actionable) becomes
/// a banner — never a native toast (#118 AC3: no duplicate toast). The
/// payload rides along when there is one.
#[cfg(any(target_os = "windows", test))]
struct BannerNotifier {
    shower: Box<dyn BannerShow + Send>,
}

#[cfg(any(target_os = "windows", test))]
impl BannerNotifier {
    fn new(shower: Box<dyn BannerShow + Send>) -> Self {
        Self { shower }
    }
}

#[cfg(any(target_os = "windows", test))]
impl Notifier for BannerNotifier {
    fn show(&self, summary: &str, body: &str) {
        self.shower.show_banner(summary, body, None)
    }

    fn show_actionable(&self, summary: &str, body: &str, payload: &str) {
        self.shower.show_banner(summary, body, Some(payload))
    }
}

/// The banner's fixed LOGICAL size (px) — the window is built with it and
/// the shower scales it to physical for the position math. 72 px: one
/// compact two-line toast row (HITL 2026-10-23: the original 96 px read as
/// a half-empty black slab once the page didn't fill the window).
#[cfg(target_os = "windows")]
const BANNER_LOGICAL_SIZE: (f64, f64) = (360.0, 72.0);
/// The gap between the banner and the work area's bottom-right corner,
/// logical px.
#[cfg(target_os = "windows")]
const BANNER_MARGIN_PX: f64 = 12.0;

/// The banner request the page takes on mount (the early race: a
/// notification may fire before the banner page's `listen` is registered —
/// the emit would be lost, so the page also PULLS whatever is pending when
/// it boots). Set on every show; the payload-less path carries null.
// NOT Windows-gated: the `banner_take_pending` command is registered on
// every platform (the invoke_handler list cannot be cfg-split); on macOS and
// Linux nothing ever writes the store, so the pull simply answers None.
#[derive(Default)]
struct PendingBannerRequest(Arc<std::sync::Mutex<Option<String>>>);

impl PendingBannerRequest {
    /// Store the show envelope — the exact JSON string the page also
    /// receives via the eval, so both delivery paths carry the same shape —
    /// and return it (the caller needs it for the eval).
    #[cfg_attr(
        not(any(target_os = "windows", test)),
        allow(dead_code)
    )]
    fn set(&self, summary: &str, body: &str, payload: Option<&str>) -> String {
        let json = serde_json::json!({
            "summary": summary,
            "body": body,
            "payload": payload,
        })
        .to_string();
        *self.0.lock().unwrap() = Some(json.clone());
        json
    }

    /// Take the pending envelope, clearing the store.
    fn take(&self) -> Option<String> {
        self.0.lock().unwrap().take()
    }
}

/// Where the banner's top-left corner goes: the work area's bottom-right,
/// pulled in by the banner size plus the margin. Physical pixels end to end
/// (the caller derives the banner's physical size from its scale factor).
/// Pure — unit-tested.
#[cfg(any(target_os = "windows", test))]
fn banner_origin(work_area: (i32, i32, u32, u32), banner: (u32, u32), margin: i32) -> (i32, i32) {
    let (wa_x, wa_y, wa_w, wa_h) = work_area;
    let (bw, bh) = banner;
    (
        wa_x + wa_w as i32 - bw as i32 - margin,
        wa_y + wa_h as i32 - bh as i32 - margin,
    )
}

/// The protocol URL carrying an exact notification payload (#117 follow-up):
/// `umux-app://notification?p=<hex(payload)>`. Hex keeps the JSON opaque to every
/// URL/quoting layer and needs no new crate; toasts are small, so doubling
/// the size is free. Pure — unit-tested.
// Dormant (#117 follow-up): toasts currently use default activation (this
// machine's shell refuses fresh self-registered schemes on click), so
// release builds have no caller until the scheme ships via the installer.
#[allow(dead_code)]
fn notification_launch_url(payload: &str) -> String {
    let mut hex = String::with_capacity(payload.len() * 2);
    for b in payload.as_bytes() {
        hex.push_str(&format!("{b:02x}"));
    }
    format!("umux-app://notification?p={hex}")
}

/// The payload from a `umux-app://notification?p=<hex>` URL, or None for
/// anything else (wrong scheme, junk, odd digit count). Pure.
// Release-only consumer (the single-instance callback) — see
// argv_has_toast_activation for the dev-build dead-code note.
#[cfg_attr(debug_assertions, allow(dead_code))]
fn payload_from_launch_url(url: &str) -> Option<String> {
    let rest = url.strip_prefix("umux-app://notification?p=")?;
    if rest.is_empty() || rest.len() % 2 != 0 {
        return None;
    }
    let mut bytes = Vec::with_capacity(rest.len() / 2);
    for i in (0..rest.len()).step_by(2) {
        bytes.push(u8::from_str_radix(&rest[i..i + 2], 16).ok()?);
    }
    String::from_utf8(bytes).ok()
}

/// The notification payload from a duplicate-process argv (#117 follow-up):
/// the first argument that IS a protocol launch URL. Pure.
// Release-only consumer (the single-instance callback) — see
// argv_has_toast_activation for the dev-build dead-code note.
#[cfg_attr(debug_assertions, allow(dead_code))]
fn payload_from_args(args: &[String]) -> Option<String> {
    args.iter().find_map(|a| payload_from_launch_url(a))
}

/// The pre-flight the frontend runs BEFORE touching the updater plugin
/// (issue #66). One invoke answers, in order: is the signer key configured
/// at all, is GitHub reachable, does a release feed (latest.json) exist.
/// Only "ok" makes the frontend call the plugin — so "offline" can no longer
/// be shown while the real situation is simply "no feed published yet".
#[tauri::command]
async fn updater_status(app: AppHandle) -> updater_probe::UpdaterStatus {
    if !updater_probe::pubkey_configured(&app) {
        return updater_probe::UpdaterStatus::Unconfigured;
    }
    updater_probe::probe_latest_json(&app).await
}

/// Pick the notifier for a panel's output thread (issue #68 on macOS; other
/// platforms keep their single path). The platform swap stays behind the
/// `Notifier` trait — call sites and the service never care which backend is
/// live, and tests exercise each path through that same boundary.
fn platform_notifier(app: &AppHandle) -> Box<dyn Notifier + Send> {
    #[cfg(target_os = "macos")]
    {
        // Bundled: the NATIVE notification with the click payload (#119).
        // Dev: osascript — the always-arrives path (see the module comment
        // above); its banners carry no click payload, so a dev ping
        // degrades to a plain notification via the trait's default.
        let bundled = std::env::current_exe()
            .map(|exe| is_bundled_app(&exe))
            .unwrap_or(false);
        if bundled {
            Box::new(MacNotifier::new(app.clone()))
        } else {
            Box::new(OsascriptNotifier)
        }
    }
    #[cfg(target_os = "windows")]
    {
        // #118: the umux-owned banner window is the Windows notification —
        // the native toast's click is dead on the Insider machine (issue
        // #118) and the banner carries the EXACT payload, so a click
        // navigates precisely. The toast survives only as AppBanner's
        // fallback.
        Box::new(BannerNotifier::new(Box::new(AppBanner::new(app.clone()))))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Box::new(NativeNotifier { app: app.clone() })
    }
}

/// The banner page's boot pull (#118): whatever notification arrived before
/// the page's listener was registered — the eval into a not-yet-loaded page
/// is lost, so the page PULLS the pending envelope once on mount. Returns
/// and clears.
#[tauri::command]
fn banner_take_pending(pending: State<'_, PendingBannerRequest>) -> Option<String> {
    pending.take()
}

/// Payload for the `config_fallback` event (Phase 18 / Issue #19, AC3).
/// Emitted when the config file was corrupt/unreadable and umux fell back to
/// default workspaces, so the renderer can show the user a clear message
/// instead of silently downgrading their setup.
#[derive(Serialize, Clone)]
struct ConfigFallbackPayload {
    message: &'static str,
}

// PERF (audit 2026-09-05): async — config reads/writes hit the disk (slow
// under real-time antivirus); the UI thread must never wait on them.
#[tauri::command]
async fn load_workspaces(app: AppHandle) -> Result<WorkspaceData, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<WorkspaceStore>();
        let (data, status) = state.load_with_status();
        // AC3: a corrupted config must not be a silent downgrade. Surface a clear
        // message both in the backend log and as an event the frontend can render.
        // Missing is a normal first run -> silent; Ok is success.
        if let Some(message) = fallback_warning(status) {
            log::warn!("[config] fallback: {message}");
            let _ = app.emit("config_fallback", ConfigFallbackPayload { message });
        }
        Ok(data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_workspaces(
    app: AppHandle,
    workspaces: Vec<Workspace>,
    groups: Vec<Group>,
    order: Vec<String>,
) -> Result<(), String> {
    // The params are named after the keys the frontend sends
    // (`invoke('save_workspaces', { workspaces, groups, order })`) — Tauri
    // maps invoke args by name, and an earlier `data: WorkspaceData`
    // signature silently rejected every save because `workspaces` never
    // reached `data`. Same rule, three keys since the tree (#48): every
    // invoke key must have its matching parameter here.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<WorkspaceStore>();
        state
            .save(&WorkspaceData {
                workspaces,
                groups,
                order,
            })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

// --- Desktop↔Terminal transfer (F1, v1.9.0 / #80; stories #79–#80) ----------

/// Id generator for the transfer's fresh ids — the CLI's `Ids` semantics
/// (clock/pid-seeded xorshift minting v4-format UUID strings; the store and
/// app treat ids as opaque strings). Incoming entities must never collide
/// with the target store's ids, so the ids are random, not sequential.
struct TransferIds(u64);

impl TransferIds {
    fn new() -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        TransferIds(nanos ^ ((std::process::id() as u64) << 32) ^ 0x9E37_79B9_7F4A_7C15)
    }

    /// A random v4-format UUID string (version/variant bits set), the exact
    /// shape the CLI's generator mints.
    fn next(&mut self) -> String {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        let a = x.to_le_bytes();
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        let b = x.to_le_bytes();
        let mut bytes = [0u8; 16];
        bytes[..8].copy_from_slice(&a);
        bytes[8..].copy_from_slice(&b);
        let mut hex = String::with_capacity(36);
        for (i, byte) in bytes.iter().enumerate() {
            if matches!(i, 4 | 6 | 8 | 10) {
                hex.push('-');
            }
            hex.push_str(&format!("{byte:02x}"));
        }
        // Version 4 + RFC 4122 variant, so the shape matches the app's ids.
        hex.replace_range(14..15, "4");
        hex.replace_range(
            19..20,
            &format!("{:x}", 0x8 | (u8::from_str_radix(&hex[19..20], 16).unwrap_or(0) & 0x3)),
        );
        hex
    }
}

/// The Desktop↔Terminal transfer's UI half (#80, REWORKED 2026-11-22): the
/// wizard. Settings → Import → "from Terminal" / "to Terminal" opens the
/// SAME picker the cmux import uses, over THREE thin commands (the old
/// one-shot `workspaces_transfer` is gone):
///
///   - `workspaces_transfer_read` scans the OTHER store (READ-ONLY) — the
///     wizard's scan beat;
///   - `workspaces_transfer_preview` merges a SCOPED source doc into the
///     target through `store_core::transfer::merge_states` — the ONE merge
///     implementation the CLI shares — and returns the full planned tree
///     plus the added rows (collision-suffixed FINAL names): the wizard's
///     live preview, writing nothing;
///   - `workspaces_transfer_export` writes the previewed tree to the TERM
///     store — the only writing beat, export-only (import applies the
///     planned tree through the app's normal save path, so the app stays
///     the single writer of its own store).
///
/// None of these shell out to the `umux` CLI (the old command's note
/// stands): a CLI import is an offline store write refused by the
/// single-writer gate (#125) whenever the app answers the socket, and a
/// merge INTO the desk store must reach the app's LIVE state (a child
/// process writing the file behind the running app would be clobbered by
/// its next save). Direction words mirror the CLI: "import" = the TERM
/// store is the source / the desk store the target, "export" the mirror
/// image — so the collision-suffix label stays "term" / "desk".
#[tauri::command]
async fn workspaces_transfer_read(
    direction: String,
    app: AppHandle,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || match direction.as_str() {
        "import" => {
            let term = WorkspaceStore::new(store_core::paths::term_config_path()).load();
            serde_json::to_value(term).map_err(|e| e.to_string())
        }
        "export" => {
            let desk = app.state::<WorkspaceStore>().load();
            serde_json::to_value(desk).map_err(|e| e.to_string())
        }
        other => Err(format!(
            "unknown transfer direction \"{other}\" — use \"import\" or \"export\""
        )),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn workspaces_transfer_preview(
    direction: String,
    source: serde_json::Value,
    app: AppHandle,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // The frontend's scope filter (transferWizard.ts) shaped this doc;
        // a malformed one is refused HERE, before anything loads.
        let scoped: WorkspaceData = serde_json::from_value(source).map_err(|e| e.to_string())?;
        let (live, label) = match direction.as_str() {
            "import" => (app.state::<WorkspaceStore>().load(), "term"),
            "export" => (
                WorkspaceStore::new(store_core::paths::term_config_path()).load(),
                "desk",
            ),
            other => {
                return Err(format!(
                    "unknown transfer direction \"{other}\" — use \"import\" or \"export\""
                ))
            }
        };
        let mut ids = TransferIds::new();
        let planned = store_core::transfer::merge_states(&live, &scoped, label, &mut || {
            ids.next()
        });
        let (rows, group_rows) = store_core::transfer::added_rows(&live, &planned);
        Ok(serde_json::json!({
            "state": planned,
            "workspaces": rows,
            "groups": group_rows,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn workspaces_transfer_export(
    planned: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let tree: WorkspaceData = serde_json::from_value(planned).map_err(|e| e.to_string())?;
        let term_store = WorkspaceStore::new(store_core::paths::term_config_path());
        let live = term_store.load();
        let doc = serde_json::json!({
            "imported": {
                "from": "desk",
                "workspaces": tree.workspaces.len().saturating_sub(live.workspaces.len()),
                "groups": tree.groups.len().saturating_sub(live.groups.len()),
            }
        });
        term_store.save(&tree).map_err(|e| e.to_string())?;
        Ok(doc)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// "to file (.json)" (PO round 2, 2026-11-22): the whole persisted DESK
/// layout doc as pretty JSON into the user's Downloads folder — one local
/// file write, no dialog, no wizard (the written path mirrors back into the
/// Settings row). Read-only for the app's own store: nothing here changes
/// the live state. The filename carries a UTC stamp
/// (`umux-layouts-YYYY-MM-DD-HHMMSS.json`, `export_file_stamp`) so exports
/// sort naturally and never overwrite each other.
#[tauri::command]
async fn workspaces_export_file(app: AppHandle) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let doc = app.state::<WorkspaceStore>().load();
        let content = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let name = format!("umux-layouts-{}.json", export_file_stamp(secs));
        let dir = match app.path().download_dir() {
            Ok(dir) => dir,
            Err(_) => {
                // No Downloads resolution (rare, sandboxed): the conventional
                // path off the home dir is the honest fallback.
                let home = std::env::var("HOME")
                    .or_else(|_| std::env::var("USERPROFILE"))
                    .map_err(|_| "could not resolve the Downloads folder".to_string())?;
                std::path::Path::new(&home).join("Downloads")
            }
        };
        let path = dir.join(&name);
        std::fs::write(&path, content).map_err(|e| e.to_string())?;
        Ok(serde_json::json!({ "path": path.display().to_string() }))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Toggle the app-wide notification mute. Returns the new state so the frontend
/// can update its indicator from the source of truth (the flag is shared with
/// every panel's notification thread, so this is the only way to flip it).
#[tauri::command]
fn set_notifications_muted(muted: bool, state: State<'_, MuteFlag>) -> bool {
    state.store(muted, Ordering::SeqCst);
    muted
}

/// Read the current mute state. The frontend calls this on mount to seed its
/// indicator (the flag lives in the backend; the UI must not assume a default).
#[tauri::command]
fn notifications_muted(state: State<'_, MuteFlag>) -> bool {
    state.load(Ordering::SeqCst)
}

/// Publish the panels the user is currently looking at (v2.1.0 PO round 6).
/// The frontend derives the set with the unread-glow's rule (377e9d0: the
/// active tab of the active workspace while the window is focused — never a
/// second definition) and sends the matching BACKEND handle ids, split into
/// the two disjoint id spaces (local PTY ids, SSH ids). The PTY/SSH poster
/// threads consult the snapshot at completion time and skip the desktop
/// notification for an on-screen panel. One full snapshot per call — later
/// calls replace, never merge. Empty lists (an unfocused/minimized window,
/// nothing open) suppress nothing, so background completions always fire.
#[tauri::command]
fn set_viewed_panels(local_ids: Vec<u32>, remote_ids: Vec<u32>, state: State<'_, ViewedFlag>) {
    state.set(local_ids, remote_ids);
}

/// Where a waiting ping's panel lives — display labels for the banner body
/// plus the ids a click needs to navigate back (#76 follow-up). One struct so
/// the invoke boundary is one key, not five.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WaitingPingTarget {
    workspace: Option<String>,
    panel: Option<String>,
    workspace_id: Option<String>,
    tab_id: Option<String>,
    panel_id: Option<String>,
}

/// Fire the presence-based waiting ping for one panel (issue #76). The
/// frontend's agent-status machine detected the transition INTO
/// needs-attention via CLI PRESENCE (panel_processes polling — never terminal
/// content) and reports WHERE via `target`. The service here applies the same
/// app-wide mute flag the bell button and the OSC completion path use — one
/// mute is one mute — and composes the fixed waiting message with the origin
/// suffix, exactly like a completion ping. The banner carries the navigation
/// payload, and the post is announced (`notification_posted`) so the
/// frontend's click/focus routing only ever consumes REAL banners. Emission
/// ONCE per transition is the caller's contract: the frontend fires on the
/// state change only, never per poll tick.
// PERF (audit 2026-09-05): async — a desktop notification is an external
// roundtrip (D-Bus / osascript / UNUserNotificationCenter); the UI thread
// must never wait on it (same reasoning as load_workspaces).
#[tauri::command]
async fn notify_panel_needs_input(
    app: AppHandle,
    target: WaitingPingTarget,
    mute: State<'_, MuteFlag>,
    last: State<'_, LastNotificationPayload>,
) -> Result<(), String> {
    let mute = Arc::clone(&*mute);
    // #117: a delivered waiting ping must be reachable from a banner click.
    let last_posted = last.inner().clone();
    let origin = PanelOrigin {
        workspace: target.workspace,
        panel: target.panel,
    };
    let payload = serde_json::json!({
        "kind": "waiting",
        "workspaceId": target.workspace_id,
        "tabId": target.tab_id,
        "panelId": target.panel_id,
    })
    .to_string();
    let emit_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let service = NotificationService::with_mute(
            platform_notifier(&app),
            Some("umux".to_string()),
            mute,
        );
        let delivered = service.notify_waiting_with_payload(&origin, Some(&payload));
        if delivered {
            last_posted.set(&payload);
            let _ = emit_app.emit("notification_posted", payload);
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Did THIS process get relaunched by a Windows toast click? (#117) Windows
/// activates an unpackaged app's banner by relaunching its shortcut target
/// with the standalone `-ToastActivated` argument; single-instance forwards
/// that argv here. Only the exact standalone flag counts — a lookalike inside
/// another argument is not a click. Pure — unit-tested.
// Release-only consumer (the single-instance callback); dev builds skip that
// plugin, so without this the dev build would flag the helper dead.
#[cfg_attr(debug_assertions, allow(dead_code))]
fn argv_has_toast_activation(args: &[String]) -> bool {
    args.iter()
        .any(|a| a.eq_ignore_ascii_case("-ToastActivated"))
}

/// Register the `umux://` protocol handler for THIS exe (#117 follow-up):
/// `HKCU\Software\Classes\umux-app\shell\open\command` = `"<exe>" "%1"`. This is
/// what the OS runs when a toast's protocol launch URL is opened — the real
/// banner-click path (a matching AUMID alone never launches the exe; proven
/// live 2026-10-22). HKEY_CURRENT_USER needs no elevation (same rule as the
/// autostart Run key, #103); `reg add /f` overwrites, so the last copy that
/// RAN owns the scheme — the autostart self-heal's settled semantics.
/// Release-only call site: a `tauri dev` run must never steal the scheme
/// from the installed app. Fire-and-forget: a failed write only costs the
/// click until the next start (banners themselves are unaffected).
#[cfg(windows)]
#[cfg_attr(debug_assertions, allow(dead_code))]
fn register_notification_scheme(exe: &str) {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
    let command = format!("\"{exe}\" \"%1\"");
    let _ = std::process::Command::new("reg")
        .args([
            "add",
            r"HKCU\Software\Classes\umux-app\shell\open\command",
            "/ve",
            "/t",
            "REG_SZ",
            "/d",
            &command,
            "/f",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

/// The raw payload of the most recently POSTED notification (#117). A Windows
/// toast click relaunches the exe with no banner id in argv — the best the
/// platform can answer is "the newest banner". Set at every
/// `notification_posted` emit site, read once by the single-instance callback
/// to emit a real `notification_activated`. Shared memory (Arc), like
/// `MuteFlag`, because posters live on PTY reader threads and the reader in
/// the callback is a different process launch entirely.
#[derive(Clone, Default)]
struct LastNotificationPayload(Arc<std::sync::Mutex<Option<String>>>);

impl LastNotificationPayload {
    fn set(&self, payload: &str) {
        *self.0.lock().unwrap() = Some(payload.to_string());
    }

    // Release-only reader (the single-instance callback); see
    // `argv_has_toast_activation` for the dev-build dead-code note.
    #[cfg_attr(debug_assertions, allow(dead_code))]
    fn get(&self) -> Option<String> {
        self.0.lock().unwrap().clone()
    }
}


/// Load the persisted feature toggles (v0.2 Phase 3 / #27). A corrupted file
/// falls back to defaults AND emits the same `config_fallback` warning the
/// workspace config uses, so the downgrade is surfaced, not silent.
// PERF (audit 2026-09-05): async — same disk-wait reasoning as load_workspaces.
#[tauri::command]
async fn load_settings(app: AppHandle) -> Result<Settings, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SettingsStore>();
        let (settings, status) = state.load_with_status();
        if let Some(message) = settings_fallback_warning(status) {
            log::warn!("[config] settings fallback: {message}");
            let _ = app.emit("config_fallback", ConfigFallbackPayload { message });
        }
        Ok(settings)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Persist the feature toggles. The param is named `settings` to match the
/// invoke key the frontend sends (`invoke('save_settings', { settings })`) —
/// Tauri maps arguments by name (see the save_workspaces comment).
#[tauri::command]
async fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<SettingsStore>();
        state.save(&settings).map_err(|e| e.to_string())?;
        // The Storestation toggle's live image rides the same write (#86):
        // the router reads an AtomicBool, never the disk.
        app.state::<RouterDriver>()
            .set_daemon_enabled(settings.storestation.daemon_enabled);
        // The gateway loop's mirror (#124): with the toggle OFF the app may
        // bind the socket (lazily, once the daemon is really gone); with it
        // ON the loop never grabs the socket from the daemon.
        gateway_service::GatewayService::global()
            .set_daemon_enabled(settings.storestation.daemon_enabled);
        // v2.0.0 (#147): the Livebar toggle's live image — ON creates the
        // tray icon (idempotent), OFF removes it, none left behind.
        livebar::sync_tray(&app, settings.livebar.enabled);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

// --- umux Storestation (v1.7.0 phase 4 / #86) ---------------------------------
//
// The Settings section's backend: a live status probe (offline is a state)
// and the toggle. Enable makes sure a daemon is running — probing first,
// spawning the bundled binary when absent (dev: it is the workspace binary
// sitting beside the app in the cargo target dir) — then installs the
// daemon-client driver. Disable runs the daemon's own graceful shutdown
// (every owned shell dies cleanly, story 110).

/// Spawn `umux-storestation run` when no daemon answers. `Ok(false)` = one
/// was already running; `Ok(true)` = we spawned it and it answered. The
/// binary is looked up beside the app executable first (installer layout +
/// the cargo target dir in dev), then PATH.
///
/// pub(crate) since v1.7.6 P2 (#102): the version gate's replace flow
/// (stop an older daemon, spawn the bundled one) reuses this spawn — one
/// spawn path, one place that knows the binary lookup and the launch flags.
pub(crate) fn spawn_daemon_if_absent() -> Result<bool, String> {
    let dir = config_dir();
    let probe = |dir: &PathBuf| {
        umux_storestation::client::Client::connect(dir, "desktop", env!("CARGO_PKG_VERSION"))
            .is_ok()
    };
    // #124: what answers the probe matters. The APP's own gateway serving
    // the socket is NOT "a daemon is running" — the gateway releases the
    // bind (suspend) and the daemon spawns into the freed path. A real
    // daemon answering stays somebody else's daemon — use it, spawn nothing.
    match umux_storestation::client::Client::connect(&dir, "desktop", env!("CARGO_PKG_VERSION")) {
        Ok(client) if client.server_kind() == "app" => {
            gateway_service::GatewayService::global().suspend_for_daemon();
            // Wait for the release to land (serve exits within one accept
            // tick) so the daemon never races an app bind for the path —
            // bounded; a stuck gateway just falls through and the flow
            // reports honestly below.
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
            while probe(&dir) {
                if std::time::Instant::now() >= deadline {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
        }
        Ok(_) => return Ok(false), // somebody else's daemon — use it, spawn nothing
        Err(_) => {}               // nothing answers — spawn below
    }
    let bin = std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.parent()
                .map(|dir| dir.join(format!("umux-storestation{}", std::env::consts::EXE_SUFFIX)))
        })
        .filter(|path| path.is_file());
    let mut command = match bin {
        Some(path) => std::process::Command::new(path),
        None => std::process::Command::new("umux-storestation"),
    };
    // Fully detached: the daemon outlives the app by design (THE DEMO).
    command
        .arg("run")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // v1.7.6 P4 (#103, story 8): enabling Storestation (or umux Core) from
    // Settings must flash NOTHING. The daemon binary is console-subsystem
    // (#101's decision), so a GUI app spawning it on Windows would open a
    // console window — Windows Terminal default host included. CREATE_NO_WINDOW
    // (through autostart::hidden, the same helper the reg.exe calls use)
    // silences the launch; the daemon routes its own output per console.rs,
    // so terminal invocations are untouched. On non-Windows the helper is
    // an identity pass-through.
    let mut command = autostart::hidden(command);
    command
        .spawn()
        .map_err(|e| {
            format!(
                "could not start umux-storestation: {e} — in dev, build it once with \
                 `cd src-tauri && cargo build` (it lands beside the app binary)"
            )
        })?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        if probe(&dir) {
            return Ok(true);
        }
        if std::time::Instant::now() >= deadline {
            return Err(
                "umux-storestation did not answer within 5 s of being started".into(),
            );
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

#[tauri::command]
async fn storestation_status(app: AppHandle) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let driver = app.state::<RouterDriver>();
        driver.storestation_status()
    })
    .await
    .map_err(|e| e.to_string())
}

/// The VERIFIED ON flow (HITL 2026-10-16, PO report): the switch once showed
/// ON while the status line said "Daemon stopped" — the toggle raced a dying
/// daemon, the connect succeeded against a listener that went away moments
/// later, and the persisted switch outlived the daemon. Now the toggle only
/// succeeds when a follow-up probe reports the daemon RUNNING: the
/// spawn/connect pair is retried inside a short budget (the spawn is a no-op
/// while any daemon answers, so a retry can never double-spawn), and an
/// unverified attempt rolls the engine state back and returns Err — the
/// switch stays OFF and the UI never lies.
fn enable_and_verify(driver: &RouterDriver) -> Result<serde_json::Value, String> {
    // #124: while this flow runs, the app's gateway must stay off the
    // socket — the daemon being enabled owns it from here on.
    gateway_service::GatewayService::global().suspend_for_daemon();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut first_pass = true;
    loop {
        if first_pass {
            spawn_daemon_if_absent()?; // a missing binary reports its dev hint once
            first_pass = false;
        } else {
            let _ = spawn_daemon_if_absent();
        }
        if driver.connect_daemon().is_ok() {
            let status = driver.storestation_status();
            if status.get("running").and_then(serde_json::Value::as_bool) == Some(true) {
                return Ok(status);
            }
        }
        if std::time::Instant::now() >= deadline {
            driver.reset_daemon_connection();
            // The enable failed — the gateway owes the user its live reads
            // again (#124): lift the suspension so the loop rebinds.
            gateway_service::GatewayService::global().resume();
            return Err(
                "the umux Storestation daemon did not stay up after being enabled — try the \
                 toggle again (it may have raced a shutdown that was still in progress)"
                    .into(),
            );
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
}

#[tauri::command]
async fn storestation_set_enabled(
    app: AppHandle,
    enable: bool,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let driver = app.state::<RouterDriver>();
        if enable {
            enable_and_verify(&driver)
        } else {
            driver.disable_daemon()?;
            // The pinned handover rule (#126): the app re-binds only AFTER
            // the daemon's shutdown is CONFIRMED — two consecutive connect
            // misses (the replace_daemon rule), bounded so a wedged socket
            // never hangs the toggle.
            wait_for_daemon_gone();
            // #124: the daemon is gone — the gateway may take the socket
            // back (lazily; the loop probes on its own cadence).
            let gateway = gateway_service::GatewayService::global();
            gateway.set_daemon_enabled(false);
            gateway.resume();
            Ok(driver.storestation_status())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Wait until NOTHING answers the socket anymore (two consecutive connect
/// misses, 300 ms apart — the replace_daemon rule), bounded at 5 s. The
/// OFF-toggle handover's "shutdown confirmed" gate (#126).
fn wait_for_daemon_gone() {
    let dir = config_dir();
    let version = env!("CARGO_PKG_VERSION");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut misses = 0;
    while misses < 2 && std::time::Instant::now() < deadline {
        let answering =
            umux_storestation::client::Client::connect(&dir, "desktop", version).is_ok();
        if !answering {
            misses += 1;
            std::thread::sleep(std::time::Duration::from_millis(300));
        } else {
            misses = 0;
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
    }
}

/// The autostart toggle (#89, v1.7.0 phase 7): install/remove the login
/// mechanism (Run key / LaunchAgent / systemd unit) that starts the daemon
/// headless at login. The persisted setting is written by the FRONTEND
/// through save_settings after this answers — this command only touches the
/// OS mechanism, so an ordinary settings save can never re-run or undo an
/// install. Spawned processes are hidden (reg.exe would flash a console).
#[tauri::command]
async fn storestation_set_autostart(enable: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || autostart::set_autostart(enable))
        .await
        .map_err(|e| e.to_string())?
}

/// The Core (Always-On device) toggle (v1.7.5 phase 2, #94): the pessimistic
/// flow, same as the Storestation toggle — ON first makes sure a daemon is
/// running (spawn if absent: Core's whole point is "every window closed"),
/// then sends `core.set` over the socket. OFF with no daemon is already the
/// released state (the block dies with the daemon), answered as success so
/// the switch never hangs on an absent daemon. There is NO app-side setting
/// to save: the flag is daemon-owned state (the plan's durable decision) —
/// the returned view is the truth the switch mirrors.
#[tauri::command]
async fn core_set_enabled(enable: bool) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if enable {
            spawn_daemon_if_absent()?;
        }
        let dir = config_dir();
        let sent = match umux_storestation::client::Client::connect(
            &dir,
            "desktop",
            env!("CARGO_PKG_VERSION"),
        ) {
            Ok(mut client) => {
                client.call("core.set", serde_json::json!({ "enabled": enable }))
            }
            Err(umux_storestation::client::ConnectError::NotRunning { .. }) if !enable => {
                // Nothing to release — that IS the off state.
                Ok(serde_json::json!({
                    "enabled": false,
                    "held": false,
                    "instruction": null,
                }))
            }
            Err(other) => Err(other.to_error_obj()),
        };
        sent.map_err(|e| e.message)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The Core Session ops (#114, phase 4): Settings drives the SAME daemon
/// ops as the CLI (`core.session.start|extend|stop`) — one source of truth.
/// The pessimistic mirror contract matches `core_set_enabled`: START first
/// makes sure a daemon is running (the session's point is "every window
/// closed"), then sends the op; the returned view is the truth the UI
/// mirrors. Offline extend/stop are already the ended state (the session
/// dies with the daemon), answered as success so the controls never hang
/// on an absent daemon. Daemon-answered refusals (Core ON, the 24 h cap)
/// surface as Err — the section renders them, never silence.
#[tauri::command]
async fn core_session_start(duration_secs: u64) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        spawn_daemon_if_absent()?;
        core_session_op("core.session.start", serde_json::json!({ "durationSecs": duration_secs }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn core_session_extend(duration_secs: u64) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_session_op("core.session.extend", serde_json::json!({ "durationSecs": duration_secs }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn core_session_stop() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_session_op("core.session.stop", serde_json::json!({}))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One Core Session round trip over the socket (the shared body of the
/// three commands above). Offline extend/stop read as the inactive view —
/// nothing survives a dead daemon to extend or stop.
fn core_session_op(op: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
    let dir = config_dir();
    let sent = match umux_storestation::client::Client::connect(
        &dir,
        "desktop",
        env!("CARGO_PKG_VERSION"),
    ) {
        Ok(mut client) => client.call(op, params),
        Err(umux_storestation::client::ConnectError::NotRunning { .. }) => Ok(
            serde_json::json!({
                "enabled": false,
                "held": false,
                "instruction": null,
                "session": {
                    "active": false,
                    "endsAt": null,
                    "remainingSecs": null,
                    "lastEndedAt": null,
                    "lastEndReason": null,
                },
            }),
        ),
        Err(other) => Err(other.to_error_obj()),
    };
    sent.map_err(|e| e.message)
}

/// Factory reset (#74): remove EVERY umux state file — workspaces.json (the
/// workspace/layout/tree store) and settings.json — so the next launch boots
/// first-run clean. The frontend restarts the app afterwards (plugin-process
/// relaunch), so the fresh state is what the user actually sees.
#[tauri::command]
fn reset_all(app: AppHandle) -> Result<(), String> {
    reset_store_files(&config_dir()).map_err(|e| format!("reset failed: {e}"))?;
    // quickupdate 2026-09-18: the geometry plugin keeps .window-state.json in
    // the identifier config dir (a directory of ours with nothing else in it),
    // so the reset clears it too — "Reset" forgets the window size as well.
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::remove_file(dir.join(tauri_plugin_window_state::DEFAULT_FILENAME));
    }
    Ok(())
}

/// Raw installed-shell probes for the Settings "Default shell" picker (#77):
/// PATH scan everywhere, /etc/shells + the login shell on Unix, registry App
/// Paths on Windows. RAW results only — ranking, dedup, and display names
/// live in the pure TS ShellDetector (src/shellDetector.ts); nothing here
/// assumes any specific shell exists, so an empty list is a valid answer.
// PERF (2026-09-11): async — the probe scans every PATH dir × known shells
// (hundreds of stat calls) and on Windows spawns up to eight `reg query`
// children (hundreds of ms warm, seconds under antivirus). This used to be a
// SYNC command — Tauri runs those on the UI thread — and the frontend calls it
// at every boot (the #78 arrow needs the shell count) and on every Settings
// open, so the whole window froze right at startup. Same fix as panel_cwds /
// panel_processes (audit 2026-09-05): the probe runs on a worker thread and
// the UI thread is never involved. A failed join degrades to the empty list —
// the same answer the frontend already treats as "no shells detected".
#[tauri::command]
async fn list_shells() -> Vec<shell_probe::ShellProbe> {
    tauri::async_runtime::spawn_blocking(shell_probe::probe_shells)
        .await
        .unwrap_or_default()
}

/// Open settings.json with the platform's default handler (Settings footnote
/// link): the file the toggles persist to, revealed in the user's own editor.
/// Fire-and-forget spawn — a GUI editor may stay open for hours, so we never
/// wait on it; a failed SPAWN (opener binary missing) is the only error the
/// frontend sees, and it logs it without breaking the dialog.
#[tauri::command]
fn open_settings_file() -> Result<(), String> {
    let path = settings_path();
    #[allow(unused_mut)]
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = std::process::Command::new("open");
        c.arg(&path);
        c
    } else if cfg!(target_os = "windows") {
        // One plain argument into explorer — no shell, no quoting pitfalls;
        // explorer opens the file with its default association.
        let mut c = std::process::Command::new("explorer");
        c.arg(&path);
        c
    } else {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&path);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("open settings file failed: {e}"))
}

/// Poll the ssh child's exit code (briefly, after its output stream ended) and
/// translate a connection-failure exit into a clear, user-readable message.
/// Returns `None` for a clean exit or a remote-command exit (the connection
/// itself was fine). Used by the `ssh_open` reader thread to emit `ssh_exit`.
///
/// This is the testable core of the async-error path; it composes the pure
/// `friendly_ssh_exit` translator with one bounded poll through the driver.
fn poll_ssh_exit(app: &AppHandle, id: u32, host: &str) -> Option<String> {
    let driver = app.state::<RouterDriver>();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let code = loop {
        match driver.ssh_exit_code(id) {
            Ok(Some(c)) => break c,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    return None;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(_) => return None,
        }
    };
    ssh_manager::friendly_ssh_exit(code, host)
}

/// Run one chunk of PTY output through the OSC parser and dispatch any
/// completion events it surfaces. Returns the parser's full view of the chunk:
/// the bytes the terminal should still see (everything that wasn't a
/// recognized notification sequence — byte-identical to the input for non-OSC
/// bytes, satisfying "normal terminal output is unaffected by the parser being
/// active"), the notification events, and any cwd report.
///
/// Each notification goes out with a navigation payload (#76 follow-up: which
/// pty fired — a click on the banner returns to this panel), so the caller
/// should echo `notification_posted` for the frontend's click/focus routing.
///
/// `suppress_notification` (v2.1.0 PO round 6) is the caller's per-chunk
/// answer to "is this panel on screen right now": when true, ONLY the desktop
/// notification is skipped — parsing, the returned events (the renderer's
/// status machine and unread glow still hear about the completion) and the
/// byte passthrough are untouched, exactly like the mute gate.
///
/// The parser is held by the caller (one per PTY) so sequences split across
/// chunk boundaries are recognized across calls. This is the testable core of
/// the PTY-output wiring; `pty_open` plugs a real `Notifier` into it.
fn process_pty_chunk(
    parser: &mut OscParser,
    service: &NotificationService,
    origin: &PanelOrigin,
    pty_id: u32,
    suppress_notification: bool,
    bytes: &[u8],
) -> osc_parser::PushResult {
    let result = parser.push(bytes);
    let payload = serde_json::json!({ "kind": "completion", "ptyId": pty_id }).to_string();
    for event in &result.events {
        if !suppress_notification {
            service.notify_with_payload(event, origin, Some(&payload));
        }
    }
    // The whole PushResult travels back so the reader thread can ALSO emit the
    // per-panel completion signal (`pty_completion` / `ssh_completion`) and any
    // cwd report (`pty_cwd`). The notify above (desktop notification) is
    // unchanged — v0.1 behavior.
    result
}

/// The user's real login shell from the OS user database (getpwuid), or None.
///
/// A GUI-launched app (Finder/Dock on macOS, a desktop launcher on Linux)
/// inherits NO `$SHELL` at all, so when `$SHELL` is missing this is the truth
/// about which shell the user actually runs. Without it the old fallback
/// launched `/bin/sh` for a zsh user: none of their config loaded — no prompt
/// integration (git missing from the prompt), no aliases (macOS report
/// 2026-09-07).
#[cfg(unix)]
pub(crate) fn passwd_shell() -> Option<String> {
    // SAFETY: getpwuid returns a pointer into libc's static per-user storage;
    // the shell path is copied out immediately and nothing else is retained.
    unsafe {
        let pw = libc::getpwuid(libc::getuid());
        if pw.is_null() {
            return None;
        }
        let shell = std::ffi::CStr::from_ptr((*pw).pw_shell).to_string_lossy().into_owned();
        if shell.is_empty() {
            None
        } else {
            Some(shell)
        }
    }
}

#[cfg(not(unix))]
pub(crate) fn passwd_shell() -> Option<String> {
    None
}

/// Decide which shell binary to launch for a panel.
///
/// An explicit override (from a future WorkspaceStore config) wins; otherwise
/// the default is per-OS (v1.0 Phase 9 / #33): Windows PowerShell on Windows
/// (the in-box Windows PowerShell 5.1 — always present on Windows 10+, which
/// pwsh is not), then the user's `$SHELL`, then their passwd login shell (a
/// GUI launch has no `$SHELL` env var to read), then `/bin/sh`.
pub fn resolve_shell(shell: Option<&str>) -> String {
    resolve_shell_from(
        shell,
        std::env::var("SHELL").ok().filter(|s| !s.is_empty()),
        passwd_shell(),
    )
}

/// Pure decision core of `resolve_shell` — the env and passwd lookups are the
/// only OS-bound parts, injected here so the whole chain is testable.
fn resolve_shell_from(
    shell: Option<&str>,
    env_shell: Option<String>,
    passwd: Option<String>,
) -> String {
    if let Some(s) = shell {
        return s.to_string();
    }
    if cfg!(windows) {
        return "powershell.exe".to_string();
    }
    env_shell
        .or(passwd)
        .unwrap_or_else(|| "/bin/sh".to_string())
}

/// The user's home directory ($HOME on unix, $USERPROFILE on Windows), or
/// None when unset or not an existing directory.
///
/// Panels must open SOMEWHERE the user can actually use. The old fallback was
/// umux's own current dir — arbitrary for a GUI launch, and after an in-app
/// updater relaunch it can even be a DELETED directory (macOS 2026-09-07: the
/// shell opened "in a dot", `ls` answered "Operation not permitted", lsof
/// reported the cwd as "."). The home dir is what every native terminal does.
fn home_dir() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    match std::env::var(var) {
        Ok(dir) if !dir.is_empty() && std::path::Path::new(&dir).is_dir() => {
            Some(PathBuf::from(dir))
        }
        _ => None,
    }
}

/// Decide the working directory a new shell starts in (v0.2 Phase 5 / #29).
/// A cwd saved in the session snapshot wins when it still exists, is a
/// directory, and is ABSOLUTE — a relative value (e.g. the "." lsof once
/// reported for a shell in a dead directory, macOS 2026-09-07) would resolve
/// against umux's own — arbitrary, GUI-launch — cwd and must not pose as a
/// saved location. Anything else falls back to the user's home dir — a GUI
/// launch's own current dir is an arbitrary system location and can be dead
/// after an updater relaunch (see `home_dir`) — then the app's current dir,
/// then `/`.
pub fn resolve_cwd(cwd: Option<&str>) -> PathBuf {
    match cwd {
        Some(dir)
            if !dir.is_empty()
                && std::path::Path::new(dir).is_absolute()
                && std::path::Path::new(dir).is_dir() =>
        {
            PathBuf::from(dir)
        }
        _ => home_dir()
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"))),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // v1.0 Phase 8 / #32: relocate config from the legacy location BEFORE
    // anything reads it (the settings seed below is the first reader).
    // No-op on Linux (same directory) and on a fresh Mac (nothing to move).
    migrate_legacy_config(&config_dir(), &legacy_config_dir());

    // Seed the app-wide notification flag from the persisted settings (v0.2
    // Phase 3 / #27): the AtomicBool is the runtime gate every panel's
    // notification thread reads; settings.json is its persisted form, so a
    // disabled-notifications toggle survives a restart.
    let settings_store = SettingsStore::new(settings_path());
    let initial_settings = settings_store.load();
    let mute: MuteFlag = Arc::new(AtomicBool::new(!initial_settings.notifications_enabled));
    // v2.1.0 PO round 6: the viewed-panels snapshot starts EMPTY — nothing is
    // on screen at boot, so every completion notifies until the frontend
    // publishes its first snapshot (the mirror of the mute flag's default).
    let viewed_flag: ViewedFlag = Arc::new(ViewedPanels::default());
    // #117: what a real Windows banner click resolves to (the newest posted
    // notification). Posters set it from their threads; the single-instance
    // callback reads it when the toast-activated relaunch arrives.
    let last_payload = LastNotificationPayload::default();
    // v0.2 Phase 6 / #30, quickupdate 2026-09-12 (Adam): analytics has NO
    // kill switch — the old analyticsEnabled field is gone from the schema
    // (the CLI's config get/set entries and the settings field no longer
    // exist). Since quickupdate 2026-11-14 the anonymous launch counter
    // lives in the FRONTEND (src/analytics.ts → counterapi.dev, public
    // counter, no key); the Rust side ships no analytics at all.

    // The SessionCore router (#85 seam + #86 daemon face): seeded with the
    // persisted Storestation toggle. Startup with the daemon ON connects
    // lazily — the first panel open (or the Settings status row) makes the
    // socket connection, so a daemon that is not up yet never blocks boot.
    let router = RouterDriver::new(initial_settings.storestation.daemon_enabled);

    // The socket gateway's daemon mirror (#124): the loop must never grab
    // the socket while the Storestation toggle is ON — seed it from the
    // persisted setting before anything can bind.
    gateway_service::GatewayService::global()
        .set_daemon_enabled(initial_settings.storestation.daemon_enabled);

    let builder = tauri::Builder::default();
    // #117 follow-up: the toast click launches `umux://…` — own the scheme
    // before anything else. Release-only (see register_notification_scheme).
    #[cfg(all(windows, not(debug_assertions)))]
    if let Ok(exe) = std::env::current_exe() {
        register_notification_scheme(&exe.to_string_lossy());
    }
    // #87 (v1.7.0 phase 5): single-instance goes FIRST in release builds —
    // the plugin requires being the first one registered, because it decides
    // BEFORE anything else runs whether this process is the duplicate
    // (which it then sends to the existing instance and exits). The
    // callback runs in the FIRST instance: bring its main window to
    // the front, so `umux attach` and a second launch are both
    // idempotent focuses. A failure to find the window (still
    // booting) is a silent no-op — the window is visible from
    // process start and will be there a moment later anyway.
    //
    // Dev builds skip the plugin entirely (2026-10-02): the macOS lock is a
    // /tmp socket keyed by the app identifier alone, so `tauri dev` and the
    // installed /Applications copy fought over the SAME singleton and the
    // dev process exited silently with no window and no error. Before
    // v1.7.0 dev and the installed app coexisted fine; release behavior is
    // unchanged.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(
        |app, args, _cwd| {
            // #117 follow-up: a duplicate launch carrying `umux-app://notification?p=…`
            // IS a banner click (protocol activation) — the URL names the EXACT
            // notification. Older shape: `-ToastActivated` (never seen in the
            // wild, kept as a fallback) resolves to the last posted payload.
            let payload = payload_from_args(&args)
                .or_else(|| argv_has_toast_activation(&args).then(|| ()).and_then(|_| app.state::<LastNotificationPayload>().get()));
            if let Some(payload) = payload {
                let _ = app.emit("notification_activated", payload);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        },
    ));
    let builder = builder
        // The SessionCore seam (#85): the ONE managed state the session
        // commands go through. The in-process driver is today's face
        // (Storestation OFF — byte-identical to v1.6.x); with the daemon ON
        // the same trait routes to the socket driver.
        .manage(router)
        .manage(WorkspaceStore::new(config_path()))
        .manage(settings_store)
        .manage(mute)
        .manage(viewed_flag)
        .manage(last_payload)
        .manage(PendingBannerRequest::default())
        // v2.0.0 (#147): the Livebar's menu-update inbox + parked tray menu —
        // managed before setup, which reads it through sync_tray/ensure_tray.
        .manage(livebar::LivebarState::default())
        .invoke_handler(tauri::generate_handler![
            pty_open,
            pty_write,
            pty_resize,
            pty_close,
            pty_suspend,
            pty_resume,
            pty_is_busy,
            pty_debug_paint,
            panel_cwds,
            panel_processes,
            git_branches,
            tab_ports,
            ssh_open,
            ssh_write,
            ssh_resize,
            ssh_close,
            load_workspaces,
            save_workspaces,
            workspaces_transfer_read,
            workspaces_transfer_preview,
            workspaces_transfer_export,
            workspaces_export_file,
            set_notifications_muted,
            notifications_muted,
            set_viewed_panels,
            notify_panel_needs_input,
            banner_take_pending,
            load_settings,
            save_settings,
            livebar::livebar_update,
            livebar::livebar_show_panel,
            livebar::livebar_hide_panel,
            gateway_service::gateway_live_state_respond,
            gateway_service::gateway_op_respond,
            storestation_status,
            storestation_set_enabled,
            storestation_set_autostart,
            core_set_enabled,
            core_session_start,
            core_session_extend,
            core_session_stop,
            reset_all,
            list_shells,
            open_settings_file,
            updater_status,
            cmux_import::read_cmux_import_sources,
            herdr_import::read_herdr_import_sources,
        ]);

    // Issue #66: in-app updates. The updater plugin serves `check()` to the
    // frontend (GitHub Releases latest.json is the only endpoint — zero-cost
    // policy); the process plugin provides `relaunch()` so "download + apply +
    // restart" is one click. Signature verification is enforced by the plugin
    // itself against `plugins.updater.pubkey` — an unsigned or tampered bundle
    // is rejected before anything is written to disk.
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Issue #68: the bundled macOS notifier posts through this plugin
        // (UNUserNotificationCenter); on Linux/Windows the plugin is idle —
        // their notifiers shell out as before, behavior unchanged.
        .plugin(tauri_plugin_notification::init())
        // Issue #72: clicking a listening port opens http://localhost:{port}
        // in the system browser (open-url); copy stays on the frontend.
        .plugin(tauri_plugin_opener::init())
        // #HITL-2026-11-07: the system clipboard read/write for the terminal —
        // the webview clipboard API is isolated on Wayland (WebKitGTK), so
        // Ctrl+Shift+C/V fall back to the OS-level clipboard through it.
        .plugin(tauri_plugin_clipboard_manager::init())
        // Window geometry persistence (quickupdate 2026-09-18): size, position,
        // maximized and fullscreen are saved when the app exits and restored at
        // window creation, so the app reappears exactly as it was left. VISIBLE
        // is deliberately NOT tracked: the main window is visible from process
        // start since the splash removal (quickupdate 2026-11-18), and
        // DECORATIONS is not user-adjustable in umux. The denylist stops the
        // plugin from ever saving the hidden Windows banner window's box.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(window_state_flags())
                .with_denylist(&["notification-banner", "livebar"])
                .build(),
        );

    builder
        .setup(move |app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // v1.7.6 P4 (#103, story 7): the RELEASE self-heal. On first
            // launch of the fixed build, the platform autostart artifact is
            // reconciled with the persisted intent and the installed daemon:
            // a wrong-target entry (the PO's poisoned dev-tree Run key) is
            // rewritten, a leftover with intent OFF is removed, an artifact
            // missing after an in-app update (the uninstaller half removed
            // it) is reinstalled when settings still say ON. Dev builds must
            // never touch the OS artifact — the same rule the toggle's dev
            // guard enforces — so this is release-only. Silent by contract
            // (Settings already shows daemon status): background thread, the
            // outcome is only logged, and boot never waits for it.
            #[cfg(not(debug_assertions))]
            {
                let autostart_intent = initial_settings.storestation.autostart_enabled;
                let _ = std::thread::Builder::new()
                    .name("autostart-self-heal".into())
                    .spawn(move || match autostart::heal_autostart(autostart_intent) {
                        Ok(outcome) => log::info!("autostart self-heal: {outcome:?}"),
                        Err(e) => log::warn!("autostart self-heal failed: {e}"),
                    });
            }
            // HITL fix 2026-09-10: WebView2's BROWSER accelerator keys (F5,
            // F12, Ctrl+Shift+C/I, print/zoom chords) are consumed by the
            // webview before the page ever sees them — Ctrl+Shift+C opened
            // DevTools instead of letting the terminal copy its selection
            // (clipboardShortcut never ran). A terminal owns its own
            // keyboard: turn the browser accelerators off entirely. Failures
            // log and continue — a missing settings interface must never
            // keep the window from opening.
            #[cfg(windows)]
            if let Some(win) = app.get_webview_window("main") {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings6;
                let result = win.with_webview(move |webview| unsafe {
                    use windows::core::Interface;
                    let controller = webview.controller();
                    let Ok(core) = controller.CoreWebView2() else {
                        log::warn!("[accelerators] CoreWebView2 unavailable");
                        return;
                    };
                    let Ok(settings) = core.Settings() else {
                        log::warn!("[accelerators] WebView2 settings unavailable");
                        return;
                    };
                    match settings.cast::<ICoreWebView2Settings6>() {
                        Ok(s6) => {
                            if let Err(e) = s6.SetAreBrowserAcceleratorKeysEnabled(false) {
                                log::warn!("[accelerators] disable failed: {e}");
                            }
                        }
                        Err(e) => log::warn!("[accelerators] settings6 cast failed: {e}"),
                    }
                });
                if let Err(e) = result {
                    log::warn!("[accelerators] with_webview failed: {e}");
                }
            }
            // HITL fix 2026-11-15 (the Windows zombie): the notification-banner
            // window (#118) lives HIDDEN for the app's whole lifetime, so when
            // the main window was destroyed the event loop still had a living
            // window and never ended — the process stayed alive window-less
            // (only the single-instance helper remained) and every later
            // launch was silently swallowed by the single-instance forward.
            // When the main window is gone, the app IS over: exit cleanly, so
            // the RunEvent::Exit path (gateway socket/pid cleanup) still runs.
            // macOS/Linux are unaffected there (the banner is Windows-only,
            // #118) — the guard is unconditional and harmless everywhere.
            {
                let handle = app.handle().clone();
                if let Some(win) = app.get_webview_window("main") {
                    win.on_window_event(move |event| {
                        if matches!(event, tauri::WindowEvent::Destroyed) {
                            handle.exit(0);
                        }
                    });
                }
            }
            // #118: the umux notification banner window (Windows only —
            // macOS keeps its NATIVE notifications, whose click now
            // navigates via the mac-notification-sys delegate, #119; Linux
            // keeps its native path untouched). Created
            // HIDDEN at boot so the first notification paints instantly,
            // then shown per ping by AppBanner. focusable(false) is the
            // whole point of the banner: appearing must never steal focus,
            // while a click still lands (a WS_EX_NOACTIVATE window receives
            // mouse input without activating). transparent(true) lets the
            // page paint rounded corners; skip_taskbar keeps it out of the
            // taskbar/alt-tab. A failed build logs and continues — the
            // notifier falls back to the native toast.
            #[cfg(target_os = "windows")]
            {
                use tauri::{WebviewUrl, WebviewWindowBuilder};
                match WebviewWindowBuilder::new(
                    app,
                    "notification-banner",
                    WebviewUrl::App("banner.html".into()),
                )
                .title("umux notification")
                .decorations(false)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .focusable(false)
                .transparent(true)
                .visible(false)
                .inner_size(
                    BANNER_LOGICAL_SIZE.0,
                    BANNER_LOGICAL_SIZE.1,
                )
                .build()
                {
                    Ok(banner) => {
                        let _ = banner.hide();
                    }
                    Err(e) => log::warn!("[banner] window build failed: {e}"),
                }
            }
            // #124: the socket gateway's ownership loop — the app serves the
            // local socket whenever the daemon does not answer (probe first,
            // bind if absent). One thread for the whole app lifetime.
            gateway_service::GatewayService::spawn(app.handle().clone());
            // v2.0.0 (#147): the umux Livebar — the tray icon follows the
            // `livebar.enabled` gate (default ON: the recorded PO exception).
            // Lives with the app window, NOT Storestation: no daemon, and the
            // main window's X/close behavior stays untouched. The menu worker
            // is spawned unconditionally (its idle wait is a parked condvar);
            // the panel window is built hidden so the first open paints fast
            // (the banner-window precedent). A failed tray build logs and
            // continues — the app runs fine without it.
            livebar::spawn_menu_worker(app.handle().clone());
            if initial_settings.livebar.enabled {
                livebar::sync_tray(app.handle(), true);
                // macOS shows the NATIVE popover (livebar_macos) — the
                // webview panel window is a Windows/Linux surface only.
                #[cfg(not(target_os = "macos"))]
                livebar::ensure_panel(app.handle());
            } else {
                // #147 diagnosis aid (PO 2026-12-14): a persisted
                // livebar.enabled=false removes the icon by design — say so
                // out loud, so "where is the Livebar?" is answered by the
                // console instead of a silent boot.
                log::info!("[livebar] disabled by settings (livebar.enabled=false) — no tray icon will show; turn the switch back on in Settings → umux Livebar");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, event| {
            // The gateway's socket/pid files are ours to clean on the clean
            // exit path (the daemon's rule, #124); a crash leaves them for
            // the next prepare on either side to sweep.
            if let tauri::RunEvent::Exit = event {
                let gateway = gateway_service::GatewayService::global();
                gateway.stop_for_exit();
                // The gateway's socket/pid files are ours to clean on the
                // clean exit path ONLY when the gateway served them. With
                // the Storestation toggle ON the files belong to the daemon
                // process, which outlives us — deleting them leaves a live
                // daemon deaf (its listener holds an unlinked inode; the
                // next probe answers "not running").
                if gateway_service::GatewayService::should_clean_files(gateway.daemon_enabled()) {
                    umux_storestation::gateway::cleanup(&config_dir());
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    // T1 (AC3 — non-default shell can be used when configured):
    //   Input:  Some("/bin/dash")
    //   Output: "/bin/dash" verbatim — an explicit override wins, untouched.
    #[test]
    fn resolve_shell_with_override_returns_override() {
        assert_eq!(resolve_shell(Some("/bin/dash")), "/bin/dash");
    }

    // T2 (AC1 — default to the user's $SHELL):
    //   Input:  None
    //   Output: whatever $SHELL currently is in the process env (or "/bin/sh"
    //           if unset — that fallback branch is intentionally NOT tested
    //           here, since exercising it would require mutating the global
    //           SHELL var, unsafe under cargo's parallel test threads).
    //   Unix-only (v2.0.0 TESTY stage — surfaced by the Windows test run): on
    //   Windows resolve_shell_from answers "powershell.exe" BEFORE the env
    //   chain — the documented platform contract, the same reason T3 below is
    //   gated — so this assertion can never hold there.
    #[cfg(not(windows))]
    #[test]
    fn resolve_shell_none_uses_shell_env() {
        let expected = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        assert_eq!(resolve_shell(None), expected);
    }

    // T3 (macOS report 2026-09-07 — GUI launch has no $SHELL): with the env
    // var missing, the passwd entry decides. A zsh user launched from
    // Finder/Dock must get zsh, not /bin/sh — sh reads none of their config,
    // so the prompt lost its git integration and aliases. (Unix-only: on
    // Windows resolve_shell_from answers "powershell.exe" before the chain.)
    #[cfg(not(windows))]
    #[test]
    fn resolve_shell_without_env_uses_passwd_shell() {
        assert_eq!(
            resolve_shell_from(None, None, Some("/bin/zsh".to_string())),
            "/bin/zsh"
        );
    }

    // T4: $SHELL (a dev run from a terminal) still outranks the passwd entry.
    #[cfg(not(windows))]
    #[test]
    fn resolve_shell_env_outranks_passwd() {
        assert_eq!(
            resolve_shell_from(None, Some("/bin/bash".to_string()), Some("/bin/zsh".to_string())),
            "/bin/bash"
        );
    }

    // T5: no override, no $SHELL, no passwd entry (unknown user) — the old
    // /bin/sh last resort still applies.
    #[cfg(not(windows))]
    #[test]
    fn resolve_shell_nothing_known_falls_back_to_sh() {
        assert_eq!(resolve_shell_from(None, None, None), "/bin/sh");
    }

    // --- v0.2 Phase 5 / #29: restore cwd resolution ---------------------------

    // T-C1 (AC2 — a restored panel re-spawns in its saved cwd):
    //   Input:  Some(<a directory that exists>)
    //   Output: that directory, verbatim.
    #[test]
    fn resolve_cwd_valid_directory_wins() {
        let dir = std::env::temp_dir();
        assert_eq!(resolve_cwd(Some(dir.to_str().unwrap())), dir);
    }

    // T-C2 (AC3 — a stale snapshot value falls back to a usable directory):
    //   Input:  Some(<a path that does not exist>)
    //   Output: the user's HOME dir (macOS 2026-09-07: the old app-cwd
    //           fallback put GUI-launched panels in an arbitrary — possibly
    //           deleted — directory, "ls: Operation not permitted"). Only
    //           when HOME is unusable does the app cwd apply.
    #[test]
    fn resolve_cwd_missing_directory_falls_back() {
        let expected = home_dir()
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")));
        assert_eq!(resolve_cwd(Some("/definitely/not/a/real/dir/umux-test")), expected);
    }

    // T-C2b (macOS 2026-09-07 — the stored dot): a RELATIVE saved cwd exists
    // on disk (it resolves against the app's cwd), but it is not a real
    // saved location — it must fall back to home, not silently reopen the
    // panel wherever umux itself happens to run.
    #[test]
    fn resolve_cwd_relative_saved_value_falls_back() {
        let expected = home_dir()
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")));
        assert_eq!(resolve_cwd(Some(".")), expected);
    }

    // T-C3 (no saved cwd — panels created fresh this session):
    //   Input:  None
    //   Output: the user's HOME dir, like every native terminal (macOS
    //           2026-09-07: the app-cwd fallback opened GUI-launched panels
    //           in an arbitrary — sometimes dead — directory).
    #[test]
    fn resolve_cwd_none_falls_back() {
        let expected = home_dir()
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")));
        assert_eq!(resolve_cwd(None), expected);
    }

    // T-C4 (a hostile/accidental value naming a FILE, not a directory):
    //   Input:  Some(<path of an existing regular file>)
    //   Output: home dir — spawning a shell "in" a file is nonsense, and
    //           is_dir() (not just exists()) is what prevents it.
    #[test]
    fn resolve_cwd_file_path_falls_back() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let expected = home_dir()
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")));
        assert_eq!(resolve_cwd(Some(file.path().to_str().unwrap())), expected);
    }

    // --- Phase 13 wiring (OSC -> notification) ---

    // A recording Notifier shared between the test and the service it's boxed
    // into (NotificationService requires Notifier: Send, hence Arc<Mutex<..>>).
    #[derive(Default, Clone)]
    struct RecordingNotifier {
        calls: std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>>,
    }

    impl notification_service::Notifier for RecordingNotifier {
        fn show(&self, summary: &str, body: &str) {
            self.calls
                .lock()
                .unwrap()
                .push((summary.to_string(), body.to_string()));
        }
    }

    fn wiring_service(
    ) -> (NotificationService, RecordingNotifier) {
        let rec = RecordingNotifier::default();
        let svc = NotificationService::new(Box::new(rec.clone()), Some("umux".to_string()));
        (svc, rec)
    }

    // T3 (AC4 — normal terminal output unaffected by the parser being active):
    //   Input:  a chunk of plain (non-OSC) bytes.
    //   Output: passthrough is byte-identical to the input, and no notification
    //           fires — the parser leaves ordinary output alone.
    #[test]
    fn process_plain_chunk_passes_through_silently() {
        let (svc, rec) = wiring_service();
        let mut parser = OscParser::new();
        let bytes = b"ls -la\r\nhello world";

        let result = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, false, bytes);

        assert_eq!(result.passthrough, bytes.to_vec(), "plain bytes pass through unchanged");
        assert!(
            rec.calls.lock().unwrap().is_empty(),
            "no notification for ordinary output"
        );
        assert!(
            result.events.is_empty(),
            "no completion signal for ordinary output"
        );
    }

    // T4 (AC1 + AC2 — a completion sequence triggers a notification, no AI-tool
    //  config needed): an OSC 9 sequence (`ESC ] 9 ; <msg> BEL`) embedded in a
    //  chunk fires exactly one notification carrying the message, and the OSC
    //  bytes are stripped from what the terminal sees.
    #[test]
    fn process_chunk_with_osc9_fires_notification() {
        let (svc, rec) = wiring_service();
        let mut parser = OscParser::new();
        // "before" ESC ] 9 ; build done BEL "after"
        let bytes: Vec<u8> = [
            b'b', b'e', b'f', 0x1b, b']', b'9', b';', b'b', b'u', b'i', b'l', b'd',
            b' ', b'd', b'o', b'n', b'e', 0x07, b'a', b'f', b't',
        ]
        .to_vec();

        let result = process_pty_chunk(
            &mut parser,
            &svc,
            &PanelOrigin {
                workspace: Some("main".to_string()),
                panel: None,
            },
            0,
            false,
            &bytes,
        );

        // The terminal still sees the surrounding text, but NOT the OSC bytes.
        assert_eq!(
            result.passthrough,
            b"befaft".to_vec(),
            "OSC bytes stripped from passthrough"
        );

        let calls = rec.calls.lock().unwrap();
        assert_eq!(calls.len(), 1, "exactly one notification");
        assert!(calls[0].1.contains("build done"), "body carries the message");

        // v0.2 Phase 2 / #26: the same chunk also surfaces the parsed event so
        // the reader thread can emit the per-panel completion signal. Both
        // channels (desktop notification + status signal) fire from one chunk.
        assert_eq!(result.events.len(), 1, "exactly one completion event surfaced");
        assert_eq!(result.events[0].protocol, osc_parser::OscProtocol::Nine);
        assert!(result.events[0].body.contains("build done"));
    }

    // T5 (regression guard — parser state must persist across chunks in the
    //  wiring): a completion sequence split across two process_pty_chunk calls
    //  (terminator arrives in a later chunk) still surfaces exactly one event.
    //  If the wiring rebuilt the parser per chunk, split sequences would be lost.
    #[test]
    fn process_split_sequence_fires_once_across_chunks() {
        let (svc, rec) = wiring_service();
        let mut parser = OscParser::new();
        let first: Vec<u8> = [0x1b, b']', b'9', b';', b'h', b'i'].to_vec();
        let second: Vec<u8> = [0x07, b'x'].to_vec(); // BEL terminator + trailing byte

        let first = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, false, &first);
        let second = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, false, &second);

        // Nothing is complete until the terminator arrives.
        assert!(first.passthrough.is_empty(), "no passthrough from the unfinished sequence");
        assert!(first.events.is_empty(), "no completion event before the terminator");
        // The trailing non-OSC byte after the terminator still reaches the term.
        assert_eq!(second.passthrough, b"x".to_vec());

        let calls = rec.calls.lock().unwrap();
        assert_eq!(calls.len(), 1, "split sequence fires exactly one notification");
        assert!(calls[0].1.contains("hi"), "body carries the message: {}", calls[0].1);
        assert_eq!(
            second.events.len(),
            1,
            "split sequence surfaces exactly one completion event"
        );
    }

    // T6 (quickupdate 2026-09-13 — a cwd report rides the same wiring): the
    // shell's `9;9;<cwd>` surfaces as cwd_report for the reader thread's
    // `pty_cwd` emission, is NOT a notification, and the sequence still passes
    // through untouched (the terminal never loses bytes).
    #[test]
    fn process_chunk_with_cwd_report_surfaces_path() {
        let (svc, rec) = wiring_service();
        let mut parser = OscParser::new();
        let bytes = b"\x1b]9;9;C:\\proj\x07ok".to_vec();

        let result = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, false, &bytes);

        assert_eq!(result.cwd_report.as_deref(), Some("C:\\proj"));
        assert_eq!(result.passthrough, bytes, "cwd report passes through byte-identical");
        assert!(result.events.is_empty(), "a cwd report is not a completion");
        assert!(rec.calls.lock().unwrap().is_empty(), "no desktop notification either");
    }

    // --- macOS notifier script (v0.2 Phase 2 / #26) -------------------------

    // Issue #68 — which macOS path a process takes is decided by ONE pure
    // predicate on current_exe: a binary inside an .app bundle posts through
    // UNUserNotificationCenter WITH the click payload (#119), everything
    // else (the `tauri dev` binary under target/, cargo test itself) uses
    // osascript — the always-arrives path.
    #[cfg(target_os = "macos")]
    #[test]
    fn bundled_app_detected_by_exe_path() {
        assert!(is_bundled_app(std::path::Path::new(
            "/Applications/umux.app/Contents/MacOS/umux"
        )));
        assert!(!is_bundled_app(std::path::Path::new(
            "/Users/dev/projects/umux/src-tauri/target/debug/umux"
        )));
        assert!(!is_bundled_app(std::path::Path::new("/usr/local/bin/umux")));
    }

    // T7 (plain text needs no escaping — the notification reaches AppleScript
    // verbatim):
    //   Input:  summary "umux", body "build done"
    //   Output: display notification "build done" with title "umux"
    #[cfg(target_os = "macos")]
    #[test]
    fn apple_script_plain_text_is_verbatim() {
        assert_eq!(
            apple_notification_script("umux", "build done"),
            "display notification \"build done\" with title \"umux\""
        );
    }

    // T8 (quotes and backslashes in the message must not break out of the
    // AppleScript string literal — a hostile body can't inject script code):
    //   Input:  summary `umux "done"`, body `task "x" finished \o/`
    //   Output: every `"` escaped as `\"`, every `\` doubled.
    #[cfg(target_os = "macos")]
    #[test]
    fn apple_script_escapes_quotes_and_backslashes() {
        assert_eq!(
            apple_notification_script("umux \"done\"", "task \"x\" finished \\o/"),
            "display notification \"task \\\"x\\\" finished \\\\o/\" with title \"umux \\\"done\\\"\""
        );
    }

    // --- Phase 14: notification mute wiring (#15) --------------------------

    // T6 (AC2 — a muted flag suppresses the notification on the live stream):
    //   The real app shares ONE Arc<AtomicBool> across every panel's service so
    //   a single toggle silences the whole app. This test mirrors that wiring:
    //   it builds the service from a shared flag, flips that flag (as the Tauri
    //   `set_notifications_muted` command would), then runs an OSC 9 chunk.
    //   Input:  a shared mute flag set to true, then a chunk with an OSC 9 seq.
    //   Output: zero show() calls — no desktop notification — AND the OSC bytes
    //           are still stripped from passthrough (the parser runs regardless;
    //           only delivery is muted, not parsing).
    #[test]
    fn muted_shared_flag_suppresses_notification_from_chunk() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;

        let rec = RecordingNotifier::default();
        let flag = Arc::new(AtomicBool::new(false));
        let svc = NotificationService::with_mute(
            Box::new(rec.clone()),
            Some("umux".to_string()),
            flag.clone(),
        );
        let mut parser = OscParser::new();

        // Flip the shared flag — the command path does exactly this.
        flag.store(true, Ordering::SeqCst);

        let bytes: Vec<u8> = [0x1b, b']', b'9', b';', b'h', b'i', 0x07].to_vec();
        let result = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, false, &bytes);

        assert!(
            result.passthrough.is_empty(),
            "OSC bytes still stripped from passthrough even when muted"
        );
        assert!(
            rec.calls.lock().unwrap().is_empty(),
            "muted flag suppresses the notification on the live stream"
        );
        // v0.2 Phase 2 / #26: muting notifications must NOT mute the status
        // dot — the completion event still travels to the renderer, so the
        // panel flips to needs-attention even with notifications silenced.
        assert_eq!(
            result.events.len(),
            1,
            "completion signal still routed while muted"
        );
    }

    // --- v2.1.0 PO round 6: the viewed-panel notification gate -------------

    // A panel the user is LOOKING AT (window focused + its tab on screen)
    // skips ONLY the desktop notification: parsing, the passthrough and the
    // completion event are untouched — the exact contract `suppress=true`
    // encodes, mirroring the mute gate above. The renderer's status machine
    // and unread glow still hear about the completion.
    #[test]
    fn viewed_panel_suppresses_only_the_notification() {
        let (svc, rec) = wiring_service();
        let mut parser = OscParser::new();
        let bytes: Vec<u8> = [0x1b, b']', b'9', b';', b'h', b'i', 0x07].to_vec();

        let result = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, true, &bytes);

        assert!(
            rec.calls.lock().unwrap().is_empty(),
            "a viewed panel fires no desktop notification"
        );
        assert!(
            result.passthrough.is_empty(),
            "OSC bytes still stripped from passthrough when suppressed"
        );
        assert_eq!(
            result.events.len(),
            1,
            "completion signal still routed for a viewed panel"
        );
    }

    // The other side of the gate: a panel NOT in the viewed set (another tab,
    // another workspace) notifies as before — `suppress=false` is the plain
    // pre-round behavior. The same false answers an EMPTY published snapshot,
    // which is what an unfocused/minimized window publishes: background
    // completions always fire.
    #[test]
    fn unviewed_panel_notifies_as_before() {
        let (svc, rec) = wiring_service();
        let mut parser = OscParser::new();
        let bytes: Vec<u8> = [0x1b, b']', b'9', b';', b'h', b'i', 0x07].to_vec();

        let result = process_pty_chunk(&mut parser, &svc, &PanelOrigin::default(), 0, false, &bytes);

        let calls = rec.calls.lock().unwrap();
        assert_eq!(calls.len(), 1, "an unviewed panel notifies");
        assert!(calls[0].1.contains("hi"), "body carries the message");
        assert_eq!(result.events.len(), 1);
    }

    // Local PTY ids and SSH ids are DISJOINT id spaces (SshManager mints its
    // own from 0) — one flat set would cross-suppress a completion in SSH
    // panel 3 because local panel 3 is on screen. The snapshot travels as two
    // lists behind one lock, and a later `set` REPLACES both lists (the
    // frontend always publishes the full snapshot — never a merge). The same
    // boolean answers the reader thread's post bookkeeping: a suppressed ping
    // must not look posted, so `notification_posted` is gated by the very
    // `!is_muted() && !suppress` where `suppress` is this snapshot's answer
    // (the thread body itself is the live wiring — HITL, as with mute).
    #[test]
    fn viewed_panels_keep_local_and_remote_spaces_disjoint_and_replace_atomically() {
        let viewed = ViewedPanels::default();
        viewed.set(vec![3], vec![7]);

        assert!(viewed.is_viewed(false, 3), "local id 3 viewed");
        assert!(!viewed.is_viewed(true, 3), "local 3 must not leak into the remote space");
        assert!(viewed.is_viewed(true, 7), "remote id 7 viewed");
        assert!(!viewed.is_viewed(false, 7), "remote 7 must not leak into the local space");

        // Replacement, not merge: the next snapshot speaks for itself.
        viewed.set(vec![], vec![]);
        assert!(!viewed.is_viewed(false, 3), "old local id cleared by the new snapshot");
        assert!(!viewed.is_viewed(true, 7), "old remote id cleared by the new snapshot");
    }

    // The snapshot boots EMPTY and an unfocused window publishes empty lists:
    // an empty set must never gate — background completions always notify.
    #[test]
    fn empty_viewed_set_suppresses_nothing() {
        let viewed = ViewedPanels::default();
        assert!(!viewed.is_viewed(false, 0), "boot: nothing is on screen");
        assert!(!viewed.is_viewed(true, 0));

        viewed.set(vec![], vec![]);
        assert!(
            !viewed.is_viewed(false, 5) && !viewed.is_viewed(true, 5),
            "an empty snapshot (unfocused/minimized window) suppresses nothing"
        );
    }

    // The per-OS config-directory + migration tests moved with their code to
    // the store_core crate (#58): store_core/src/paths.rs.

    // --- #117: navigation only on a REAL banner click ------------------------
    //
    // The old focus heuristic (any window focus within 60 s of a post reads as
    // a banner click) yanked the view on every alt-tab — the bug this issue
    // fixes. The real Windows click signal is the OS relaunching the exe with
    // `-ToastActivated`; single-instance forwards that argv to the running
    // instance, which turns it into `notification_activated`.

    // T1: the exact argument Windows passes on toast activation is spotted.
    //   Input:  argv containing "-ToastActivated" among unrelated args
    //   Output: true
    #[test]
    fn argv_with_toast_activated_flag_is_detected() {
        let args = vec![
            "umux.exe".to_string(),
            "-ToastActivated".to_string(),
            "extra".to_string(),
        ];
        assert!(argv_has_toast_activation(&args));
    }

    // T2: every ordinary launch (double-click, `umux attach`, second window)
    // must NOT read as a banner click — a false positive here would re-create
    // the #117 yank through the new path.
    //   Input:  argv from a normal launch / CLI invocation
    //   Output: false
    #[test]
    fn argv_without_toast_flag_is_not_a_banner_click() {
        assert!(!argv_has_toast_activation(&[]));
        assert!(!argv_has_toast_activation(&["umux.exe".to_string()]));
        assert!(!argv_has_toast_activation(&vec![
            "umux.exe".to_string(),
            "attach".to_string(),
            "ws-1".to_string(),
        ]));
    }

    // T3: a lookalike substring inside another argument is not activation —
    // only the standalone flag counts (an unrelated "-ToastActivatedFoo" arg
    // or text mentioning it must not navigate).
    //   Input:  args that merely CONTAIN the flag text
    //   Output: false
    #[test]
    fn argv_toast_flag_must_be_standalone() {
        assert!(!argv_has_toast_activation(&["-ToastActivatedFoo".to_string()]));
        assert!(!argv_has_toast_activation(&["note -ToastActivated text".to_string()]));
    }

    // T4 (AC — the click must navigate to the notification we ANNOUNCED):
    //   Input:  a payload set after a post, then read on toast activation
    //   Output: the same raw payload string, verbatim.
    #[test]
    fn last_payload_round_trips() {
        let last = LastNotificationPayload::default();
        assert!(last.get().is_none(), "fresh state has nothing to navigate to");

        let payload = r#"{"kind":"waiting","workspaceId":"ws-1","tabId":"tab-2","panelId":"p-3"}"#;
        last.set(payload);
        assert_eq!(last.get().as_deref(), Some(payload));
    }

    // T5: the newest post wins — two pings in a row, then a click, must
    // navigate to the LATEST banner (the click carries no banner id, the
    // accepted #117 approximation).
    //   Input:  set(older) then set(newer)
    //   Output: newer
    #[test]
    fn last_payload_newest_post_wins() {
        let last = LastNotificationPayload::default();
        last.set(r#"{"kind":"completion","ptyId":1}"#);
        last.set(r#"{"kind":"waiting","workspaceId":"ws-9"}"#);
        assert_eq!(last.get().as_deref(), Some(r#"{"kind":"waiting","workspaceId":"ws-9"}"#));
    }

    // T6: clones share the memory — the emit threads and the single-instance
    // callback each hold their own clone of the managed state, so a set on
    // one clone MUST be visible through another.
    //   Input:  a clone taken BEFORE the post, reading after it
    //   Output: the posted payload (shared Arc, not a snapshot).
    #[test]
    fn last_payload_clones_share_memory() {
        let last = LastNotificationPayload::default();
        let thread_side = last.clone();
        last.set(r#"{"kind":"completion","ptyId":7}"#);
        assert_eq!(thread_side.get().as_deref(), Some(r#"{"kind":"completion","ptyId":7}"#));
    }

    // --- #117 follow-up: the toast must carry the app's REGISTERED AUMID -----
    //
    // The NSIS shortcut registers `com.umux.app`; a toast click activates the
    // app only when the toast's AUMID matches a shortcut. The dev-era
    // hardcoded 'umux' matched nothing — banner clicks did nothing at all.

    // T-AUMID1: the script targets the given AUMID verbatim.
    // (Windows-only: the script builder is a Win32 toast path — the gate
    // keeps `cargo test` compiling on macOS/Linux, where the suite simply
    // has no toast builder to exercise.)
    #[cfg(target_os = "windows")]
    #[test]
    fn toast_script_targets_the_registered_aumid() {
        let script = windows_toast_script("t", "b", "com.umux.app", None);
        assert!(
            script.contains("CreateToastNotifier('com.umux.app')"),
            "aumid slot: {script}"
        );
    }

    // T-AUMID2: the AUMID rides in the same single-quoted PowerShell literal
    // as every other string — a quote inside doubles up, never breaks out.
    #[cfg(target_os = "windows")]
    #[test]
    fn toast_script_escapes_the_aumid_slot_too() {
        let script = windows_toast_script("t", "b", "com.um'x", None);
        assert!(
            script.contains("CreateToastNotifier('com.um''x')"),
            "escaped aumid slot: {script}"
        );
    }

    // --- #117 follow-up: PROTOCOL activation (real click path on Windows) ----
    //
    // A matching AUMID alone does NOT launch the app on click (proven live
    // 2026-10-22: relaunching with -ToastActivated by hand navigates, a real
    // banner click never starts a process). The documented alternative for
    // unpackaged apps: the toast carries activationType="protocol" with a
    // `umux://` launch URL; the click makes the OS open the URL; the scheme's
    // registry handler (HKCU, self-registered at startup, no elevation)
    // launches umux with the URL as an argument, and single-instance hands it
    // to the running instance. The URL carries the EXACT payload — no more
    // "last posted" approximation.

    // T-URL1: round trip — the payload rides hex-encoded in the URL and comes
    // back verbatim.
    #[test]
    fn launch_url_round_trips_payload() {
        let payload = r#"{"kind":"waiting","workspaceId":"ws-1","tabId":"t","panelId":"p"}"#;
        let url = notification_launch_url(payload);
        assert!(url.starts_with("umux-app://notification?p="), "{url}");
        assert_eq!(payload_from_launch_url(&url).as_deref(), Some(payload));
    }

    // T-URL2: hostile input — the wrong scheme, junk, or an odd digit count
    // never yields a payload.
    #[test]
    fn launch_url_parses_only_its_own_shape() {
        assert_eq!(payload_from_launch_url("umux-app://notification"), None);
        assert_eq!(payload_from_launch_url("umux://other?p=ab"), None);
        assert_eq!(payload_from_launch_url("https://evil?p=4142"), None);
        assert_eq!(payload_from_launch_url("umux-app://notification?p=4"), None);
        assert_eq!(payload_from_launch_url("umux-app://notification?p=zz"), None);
    }

    // T-TOAST-PROTO: a toast with a launch URL activates via the protocol.
    #[cfg(target_os = "windows")]
    #[test]
    fn toast_script_with_launch_activates_protocol() {
        let script = windows_toast_script("t", "b", "com.umux.app", Some("umux-app://notification?p=4142"));
        assert!(script.contains("SetAttribute('activationType','protocol')"), "{script}");
        assert!(script.contains("SetAttribute('launch','umux-app://notification?p=4142')"), "{script}");
    }

    // T-TOAST-NOPROTO: without a launch URL there is no activation attribute
    // (the plain toast behaves exactly as before).
    #[cfg(target_os = "windows")]
    #[test]
    fn toast_script_without_launch_has_no_activation() {
        let script = windows_toast_script("t", "b", "com.umux.app", None);
        assert!(!script.contains("activationType"), "{script}");
    }

    // T-ARGV-URL: the running instance recognizes a protocol-launch argument
    // among its argv and extracts the payload.
    #[test]
    fn argv_protocol_url_yields_payload() {
        let url = notification_launch_url(r#"{"kind":"waiting"}"#);
        let args = vec!["umux-app.exe".to_string(), url];
        assert_eq!(
            payload_from_args(&args).as_deref(),
            Some(r#"{"kind":"waiting"}"#)
        );
        assert_eq!(payload_from_args(&["umux-app.exe".to_string()]), None);
    }

    // --- #118: the umux-owned Windows notification banner ---------------------

    // Recording fake for BannerShow — counts every call so the tests assert
    // on what the banner would show, not on any window detail.
    #[derive(Default, Clone)]
    struct RecordingBanner(Arc<std::sync::Mutex<Vec<(String, String, Option<String>)>>>);

    impl BannerShow for RecordingBanner {
        fn show_banner(&self, summary: &str, body: &str, payload: Option<&str>) {
            self.0.lock().unwrap().push((
                summary.to_string(),
                body.to_string(),
                payload.map(str::to_string),
            ));
        }
    }

    impl RecordingBanner {
        fn calls(&self) -> Vec<(String, String, Option<String>)> {
            self.0.lock().unwrap().clone()
        }
    }


    // T-B1 (AC: the banner sits at the bottom-right of the WORK area — above
    // the taskbar, which the work area already excludes): Input: a 1920x1040
    // work area at (0,0), a 480x144 banner, a 12 px margin. Output: the
    // banner's top-left corner so its bottom-right edge sits `margin` inside
    // the work area's bottom-right corner.
    #[test]
    fn banner_origin_sits_bottom_right_with_margin() {
        assert_eq!(banner_origin((0, 0, 1920, 1040), (480, 144), 12), (1428, 884));
    }

    // T-B2: a monitor LEFT of the primary has a negative work-area origin —
    // the math must hold, a banner on the secondary lands on the secondary.
    #[test]
    fn banner_origin_holds_for_negative_work_area_origin() {
        assert_eq!(
            banner_origin((-1920, 0, 1920, 1040), (480, 144), 12),
            (-492, 884)
        );
    }

    // T-B3 (AC3: no native toast on Windows — the banner replaces it):
    // BannerNotifier routes a plain show into the banner shower with NO
    // payload (the payload-less path has nothing to navigate to).
    #[test]
    fn banner_notifier_plain_show_carries_no_payload() {
        let rec = RecordingBanner::default();
        let notifier = BannerNotifier::new(Box::new(rec.clone()));
        notifier.show("umux", "Agent is waiting for your input");
        assert_eq!(
            rec.calls(),
            vec![(
                "umux".to_string(),
                "Agent is waiting for your input".to_string(),
                None
            )]
        );
    }

    // T-B4 (AC2: the banner carries the EXACT navigation payload): both
    // notification paths (completion + waiting ping) send their payload
    // through show_actionable — it must reach the shower untouched.
    #[test]
    fn banner_notifier_actionable_show_carries_exact_payload() {
        let rec = RecordingBanner::default();
        let notifier = BannerNotifier::new(Box::new(rec.clone()));
        let payload = r#"{"kind":"waiting","workspaceId":"w","tabId":"t","panelId":"p"}"#;
        notifier.show_actionable("umux", "Agent is waiting", payload);
        assert_eq!(
            rec.calls(),
            vec![(
                "umux".to_string(),
                "Agent is waiting".to_string(),
                Some(payload.to_string())
            )]
        );
    }

    // T-B5 (the early-race pull: the banner page may finish loading AFTER a
    // notification already fired — it takes the pending request on mount):
    // take returns the whole envelope (summary/body/payload) and CLEARS it;
    // an empty store takes to None.
    #[test]
    fn pending_banner_request_take_returns_and_clears() {
        let pending = PendingBannerRequest::default();
        assert_eq!(pending.take(), None);

        pending.set("umux", "Agent is waiting", Some(r#"{"kind":"waiting"}"#));
        let taken = pending.take().expect("pending request after set");
        let v: serde_json::Value = serde_json::from_str(&taken).unwrap();
        assert_eq!(v["summary"], "umux");
        assert_eq!(v["body"], "Agent is waiting");
        assert_eq!(v["payload"], r#"{"kind":"waiting"}"#);

        assert_eq!(pending.take(), None);
    }

    // The invisible-window guard (HITL 2026-11-19, macOS): a saved
    // fullscreen:true restored at window creation leaves the macOS window off
    // every Space — the process runs, no window shows anywhere, and the
    // single-instance forward swallows every relaunch, so "the app won't
    // start". The window is visible from process start now, so the restore
    // happens before anything can show. On macOS the fullscreen flag is
    // therefore session-local (never saved, never restored); the other
    // platforms keep the plain restore.
    #[test]
    fn window_state_flags_match_platform_fullscreen_policy() {
        let flags = window_state_flags();
        assert!(
            flags.contains(tauri_plugin_window_state::StateFlags::SIZE),
            "size must keep restoring"
        );
        assert!(
            flags.contains(tauri_plugin_window_state::StateFlags::POSITION),
            "position must keep restoring"
        );
        #[cfg(target_os = "macos")]
        assert!(
            !flags.contains(tauri_plugin_window_state::StateFlags::FULLSCREEN),
            "macOS must never restore fullscreen at creation (the off-Space invisible window)"
        );
        #[cfg(not(target_os = "macos"))]
        assert!(
            flags.contains(tauri_plugin_window_state::StateFlags::FULLSCREEN),
            "Windows and Linux keep the fullscreen restore"
        );
    }
}

/// The layouts export's filename stamp ("to file (.json)", PO round 2,
/// 2026-11-22): pure UTC "YYYY-MM-DD-HHMMSS" from UNIX seconds — the file
/// sorts naturally and two exports never collide within a second. No chrono
/// dependency: Hinnant's civil-from-days over the epoch day count.
fn export_file_stamp(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let rem = unix_secs % 86_400;
    // Civil-from-days (Howard Hinnant): valid for the whole u64-seconds range
    // that matters here; negative days cannot occur (u64 input cast).
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let y = if m <= 2 { y + 1 } else { y };
    let (h, mi, s) = (rem / 3_600, (rem % 3_600) / 60, rem % 60);
    format!("{y:04}-{m:02}-{d:02}-{h:02}{mi:02}{s:02}")
}

#[cfg(test)]
mod export_stamp_tests {
    use super::export_file_stamp;

    #[test]
    fn epoch_zero_is_new_years_day_1970() {
        assert_eq!(export_file_stamp(0), "1970-01-01-000000");
    }

    #[test]
    fn last_second_of_day_rolls_into_the_same_date() {
        assert_eq!(export_file_stamp(86_399), "1970-01-01-235959");
    }

    #[test]
    fn next_day_is_the_second() {
        assert_eq!(export_file_stamp(86_400), "1970-01-02-000000");
    }

    // Well-known epoch milestones (UTC), year and leap-year boundaries
    // included via the 400-year civil algorithm.
    #[test]
    fn known_milestones_convert() {
        assert_eq!(export_file_stamp(1_600_000_000), "2020-09-13-122640");
        assert_eq!(export_file_stamp(1_700_000_000), "2023-11-14-221320");
        // Leap day: 2024-02-29 00:00:00 UTC = 1709164800.
        assert_eq!(export_file_stamp(1_709_164_800), "2024-02-29-000000");
    }
}
