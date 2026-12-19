// livebar — the umux Livebar's backend half (v2.0.0, #147).
//
// Three pieces, mirroring the plan's B2 carve:
//   - the tray/menu-bar icon (tauri's `tray-icon` feature): the Windows tray,
//     the GNOME top-bar AppIndicator — the STATIC umux logo (the default
//     window icon). macOS does NOT build the tauri tray at all: PO 2026-12-19
//     retired the tray menu there (the "Open Livebar" item was the duplicate
//     affordance) — `livebar_macos` owns the NATIVE status item + popover;
//   - the NATIVE MENU the agent stream mirrors (Windows/Linux): one item per
//     running agent ("label rendered from the shared segment config" — the
//     same #146 segment list the panel and the Settings preview render), the
//     persistent "Open Livebar" item ALWAYS last. Clicks emit
//     `livebar_menu_click` (payload documented on [`MenuClick`]) and the
//     frontend consumes the event (F6) to jump;
//   - the livebar PANEL WINDOW shell: frameless, always-on-top,
//     skip-taskbar, shown/hidden on demand near the cursor (the page inside
//     is F6's `livebar.html`). Windows/Linux only — macOS shows the native
//     popover, never this window.
//
// Lives with the app window, NOT Storestation: with the app closed there is
// no tray icon and no daemon involvement. The MAIN window's X/close behavior
// is untouched — the panel is a separate hidden window, never a
// close-to-tray.
//
// GNOME constraint (AppIndicator has no popover API): a click opens the
// NATIVE menu — the same rebuild path every non-mac platform shares;
// Windows/KDE left-click shows the panel near the cursor instead
// (right-click menu everywhere; `menu_on_left_click(false)` keeps the
// convention).
//
// Coalescing (#147 AC): the agent stream can churn, so `livebar_update`
// pushes a snapshot into [`MenuInbox`] and a worker rebuilds the menu ONCE
// per debounce tick — N pushes inside one tick collapse into the LAST
// snapshot. The Linux menu cannot be REPLACED (AppIndicator), only have its
// content changed — so the rebuild removes the dynamic items and re-appends
// into ONE persistent menu.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::{Condvar, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// The tray icon's id — the lifecycle key (`tray_by_id`/`remove_tray_by_id`).
pub const TRAY_ID: &str = "livebar";
/// The panel window's label (also the capabilities list's window name).
pub const WINDOW_LABEL: &str = "livebar";
/// The event both agent items and "Open Livebar" emit to the frontend (F6).
pub const MENU_CLICK_EVENT: &str = "livebar_menu_click";
/// The "Open Livebar" menu item's id — persistent, always LAST in the menu.
pub const OPEN_ITEM_ID: &str = "livebar-open";
/// The "Open Livebar" label (EN, like the app's other native chrome).
pub const OPEN_ITEM_LABEL: &str = "Open Livebar";
/// Agent menu items are `livebar-agent:<panel id>` — the panel id rides the
/// id so the click payload (F6's jump target) needs no lookup table.
pub const AGENT_ITEM_PREFIX: &str = "livebar-agent:";

/// How long a burst of `livebar_update` pushes collapses before ONE rebuild
/// runs (short enough to feel instant, long enough to swallow a churn of
/// status transitions emitted back-to-back).
const DEBOUNCE: Duration = Duration::from_millis(120);

/// The panel's INITIAL logical size (px) — the window is built with it and
/// it stays the default; since #153 the panel is RESIZABLE, so a user-grown
/// size is the window's own state (the page (F6) scrolls if rows overflow).
/// Physical size = logical x scale factor at positioning time.
#[cfg(not(target_os = "macos"))]
const PANEL_LOGICAL_SIZE: (f64, f64) = (340.0, 240.0);
/// The panel's smallest useful size (logical px, #153): the resize grip and
/// the window's min size agree on this floor, so the panel can never be
/// shrunk into uselessness.
#[cfg(not(target_os = "macos"))]
const PANEL_MIN_LOGICAL_SIZE: (f64, f64) = (240.0, 160.0);
/// The gap between the cursor and the panel's nearest edge, and the margin
/// kept from the work area's edges when clamping.
const PANEL_EDGE_GAP: f64 = 8.0;
/// The extra margin kept from the WORK AREA's BOTTOM edge (#153): the work
/// area already excludes the taskbar, and this keeps the panel's bottom a
/// visible breath above the taskbar line even when the clamp parks it at
/// the lowest possible position.
#[cfg(not(target_os = "macos"))]
const PANEL_BOTTOM_MARGIN: f64 = 8.0;

// --- the menu snapshot (the frontend's F6 page pushes this) --------------------

/// One agent row of the frontend's snapshot. `cells` carries the segment
/// values the row wants to show — the menu label renders them in the
/// SEGMENT CONFIG's order (`segments` of [`MenuSnapshot`], the one #146
/// config that drives panel + menu + preview).
#[derive(Serialize, Deserialize, PartialEq, Eq, Debug, Clone)]
pub struct LivebarCell {
    pub segment: String,
    pub text: String,
}

/// One agent row: `id` is the PANEL id — the jump payload F6 consumes.
/// `status` is the machine state ("idle" / "working" / "needs-attention") —
/// the popover renders the dot + status coloring from it; the plain menu
/// (text-only by platform limits) keeps rendering the joined label.
#[derive(Serialize, Deserialize, PartialEq, Eq, Debug, Clone)]
pub struct LivebarRow {
    pub id: String,
    pub unread: bool,
    #[serde(default)]
    pub status: String,
    pub cells: Vec<LivebarCell>,
}

/// The whole snapshot behind one menu rebuild.
#[derive(PartialEq, Eq, Debug, Clone)]
pub struct MenuSnapshot {
    pub rows: Vec<LivebarRow>,
    pub segments: Vec<String>,
}

// --- the pure menu model (unit-tested below, no app needed) --------------------

/// One rebuilt menu item — the builder's output before any tauri handle
/// exists, which is what makes the model unit-testable.
#[derive(PartialEq, Eq, Debug, Clone)]
pub struct MenuItemSpec {
    pub id: String,
    pub label: String,
}

/// The row's menu label: the configured segments' texts in CONFIG order
/// joined with " | " (the plan's Agent Status | Workspace | Folder shape);
/// unknown segment names and missing/blank cells are skipped; the `unread`
/// segment renders as a leading "● " marker (the panel's whole-row underline
/// has no native-menu equivalent). A row whose config yields nothing falls
/// back to "Agent" — a menu item never renders empty.
pub fn row_label(row: &LivebarRow, segments: &[String]) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in segments {
        if seg == "unread" {
            continue;
        }
        if let Some(cell) = row.cells.iter().find(|c| c.segment == *seg) {
            let text = cell.text.trim();
            if !text.is_empty() {
                parts.push(text);
            }
        }
    }
    let body = parts.join(" | ");
    let marked = row.unread && segments.iter().any(|s| s == "unread");
    match (marked, body.is_empty()) {
        (true, true) => "● Agent".into(),
        (true, false) => format!("● {body}"),
        (false, true) => "Agent".into(),
        (false, false) => body,
    }
}

/// The pure menu model (B2 AC): rows + config → the item list — one item per
/// agent row, in the snapshot's order, with "Open Livebar" ALWAYS last.
pub fn menu_model(rows: &[LivebarRow], segments: &[String]) -> Vec<MenuItemSpec> {
    let mut items: Vec<MenuItemSpec> = rows
        .iter()
        .map(|row| MenuItemSpec {
            id: agent_item_id(&row.id),
            label: row_label(row, segments),
        })
        .collect();
    items.push(MenuItemSpec {
        id: OPEN_ITEM_ID.into(),
        label: OPEN_ITEM_LABEL.into(),
    });
    items
}

/// An agent item's menu id for a panel id.
pub fn agent_item_id(panel_id: &str) -> String {
    format!("{AGENT_ITEM_PREFIX}{panel_id}")
}

/// The click the frontend consumes (F6) to jump.
#[derive(Serialize, PartialEq, Eq, Debug, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MenuClick {
    /// An agent item: land on this panel (open the main window first if
    /// closed — F6's row-click rule).
    Agent {
        #[serde(rename = "panelId")]
        panel_id: String,
    },
    /// "Open Livebar": show the panel near the cursor.
    Open,
}

/// Menu item id → click payload. Unknown ids answer None (a stale item from
/// a menu the rebuild already replaced) — never a guessed payload; an empty
/// panel id is the same refusal.
pub fn menu_event_payload(item_id: &str) -> Option<MenuClick> {
    if item_id == OPEN_ITEM_ID {
        return Some(MenuClick::Open);
    }
    item_id
        .strip_prefix(AGENT_ITEM_PREFIX)
        .filter(|panel_id| !panel_id.is_empty())
        .map(|panel_id| MenuClick::Agent {
            panel_id: panel_id.into(),
        })
}

/// The documented event payload's wire shape (the event-shape AC pins this).
/// Agent: `{"kind":"agent","panelId":"<panel id>"}`; Open: `{"kind":"open"}`.
pub fn menu_click_json(click: &MenuClick) -> Value {
    serde_json::to_value(click).expect("MenuClick is always serializable")
}

// --- the macOS popover's content model (pure, unit-tested) ----------------------
//
// On macOS the tray menu is retired (PO 2026-12-19: one click opens ONE
// surface — the native popover; the menu's "Open Livebar" item was the
// duplicate affordance). The popover renders THIS model instead: one native
// button per agent row. The label is the SAME `row_label` text the tray menu
// renders — the one segment config drives menu (Windows/Linux), panel
// (Windows/Linux) and popover (macOS) alike — and `unread` rides along so the
// button can wear the accent.

/// One native row of the macOS popover: `id` is the PANEL id (the click
/// payload), `status` the machine state (the dot + status coloring), `unread`
/// the accent flag, `cells` the rendered segments VERBATIM (the popover styles
/// per segment: agent-status colored by state, workspace bright, others dim,
/// time-running right-aligned).
#[derive(PartialEq, Eq, Debug, Clone)]
pub struct PopoverRowSpec {
    pub id: String,
    pub status: String,
    pub unread: bool,
    pub cells: Vec<LivebarCell>,
}

/// The snapshot's rows → the popover's row list, in snapshot order. An
/// empty snapshot maps to an empty list — the placeholder ("No agents
/// running") is the AppKit glue's concern, the model never invents rows.
pub fn popover_rows(rows: &[LivebarRow]) -> Vec<PopoverRowSpec> {
    rows.iter()
        .map(|row| PopoverRowSpec {
            id: row.id.clone(),
            status: row.status.clone(),
            unread: row.unread,
            cells: row.cells.clone(),
        })
        .collect()
}

// --- coalescing (#147 AC: N updates in one tick → one rebuild) -----------------

/// The menu-update inbox. `push` overwrites the pending slot (the LAST
/// snapshot of a burst wins) and wakes the worker; the worker collapses each
/// burst in one debounce window and `take`s ONCE — the coalescing contract:
/// five pushes inside one tick leave exactly one pending snapshot, and the
/// second take answers None until a new push lands.
#[derive(Default)]
pub struct MenuInbox {
    slot: Mutex<Option<MenuSnapshot>>,
    signal: Condvar,
}

impl MenuInbox {
    pub fn push(&self, snapshot: MenuSnapshot) {
        *self.slot.lock().expect("livebar inbox lock") = Some(snapshot);
        self.signal.notify_one();
    }

    /// One pending snapshot, consumed. None = nothing owed (already built).
    pub fn take(&self) -> Option<MenuSnapshot> {
        self.slot.lock().expect("livebar inbox lock").take()
    }

    /// The worker's wait: block for the first push of a burst, then hold the
    /// debounce window so the rest of the burst lands in the slot (over-
    /// writing — the last wins). Returns true to rebuild; false only when
    /// the mutex was poisoned (never, in practice).
    pub fn wait_for_burst(&self) -> bool {
        let mut guard = self.slot.lock().expect("livebar inbox lock");
        while guard.is_none() {
            guard = match self.signal.wait(guard) {
                Ok(g) => g,
                Err(_) => return false,
            };
        }
        drop(guard);
        std::thread::sleep(DEBOUNCE);
        true
    }
}

// --- panel placement (pure, unit-tested) ---------------------------------------

/// Where the panel's top-left goes: just below-right of the cursor, clamped
/// into the bounds given — the monitor's WORK AREA since #153 (the taskbar
/// must never sit under the panel) — flipped ABOVE the cursor when the
/// bottom would overflow (the tray sits at a screen edge; the panel must
/// stay on screen). Wayland placement is best-effort by plan (sizes and
/// presence are the contract, per the Agent Wall precedent).
pub fn panel_origin(
    cursor: (f64, f64),
    panel: (f64, f64),
    bounds: (f64, f64, f64, f64),
) -> (f64, f64) {
    let (bx, by, bw, bh) = bounds;
    let mut x = cursor.0 + PANEL_EDGE_GAP;
    let mut y = cursor.1 + PANEL_EDGE_GAP;
    if y + panel.1 > by + bh {
        // Flip above the cursor; still overflowing (panel taller than the
        // screen) clamps to the bottom edge.
        y = cursor.1 - panel.1 - PANEL_EDGE_GAP;
        if y + panel.1 > by + bh {
            y = by + bh - panel.1 - PANEL_EDGE_GAP;
        }
    }
    if x + panel.0 > bx + bw {
        x = bx + bw - panel.0 - PANEL_EDGE_GAP;
    }
    // Never cross the top/left edge.
    if x < bx {
        x = bx;
    }
    if y < by {
        y = by;
    }
    (x, y)
}

// --- Windows: promote the fresh tray icon out of the hidden chevron (#147) ------
//
// Windows parks a new tray icon under the taskbar's hidden-icons chevron
// until it is promoted. Per-icon promotion lives in the registry at
// HKCU\Control Panel\NotifyIconSettings\<key>\IsPromoted (REG_DWORD) — the
// SAME flag the Settings > Personalization > Taskbar > Other system tray
// icons toggle writes. The `<key>` name is a hash explorer computes from the
// icon's registration — an explorer-internal format (verified 2026-12-15 on
// the PO's machine: decimal u64 keys, NOT a hash of the path one could
// reproduce), so umux does not try to recompute it: it finds the key(s)
// explorer keeps for THIS exe by their `ExecutablePath` value and flips
// IsPromoted to 1 right after the tray is created. On a first-ever run the
// key may not exist yet (explorer writes it asynchronously once the icon
// registers) — a bounded background retry bridges that gap.
//
// The rules the PO set:
//   - promote ONLY at tray creation (an app start or a Settings toggle on);
//     a manual demotion survives the running app and is re-promoted at the
//     next start;
//   - toggling the tray OFF never touches the key — de-promotion stays the
//     user's choice;
//   - any registry failure logs the manual instruction; the tray keeps
//     working either way.

/// The manual promotion path for a registry refusal (EN, like the app's
/// other native chrome).
#[cfg(target_os = "windows")]
const PROMOTE_MANUAL: &str =
    "pin it by hand: Settings > Personalization > Taskbar > Other system tray icons > umux ON";

/// One promotion attempt: set IsPromoted=1 on every NotifyIconSettings key
/// explorer keeps for `exe_path` (matched case-insensitively — Windows
/// paths; every matching key, so a stale registration cannot shadow the
/// live one). Ok(false) = no key for this exe yet.
#[cfg(target_os = "windows")]
fn promote_tray_once(exe_path: &str) -> std::io::Result<bool> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
    use winreg::RegKey;

    const SETTINGS_SUBKEY: &str = "Control Panel\\NotifyIconSettings";
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let root = hkcu.open_subkey_with_flags(SETTINGS_SUBKEY, KEY_READ)?;
    let mut hits: Vec<String> = Vec::new();
    for name in root.enum_keys() {
        // A vanishing key or one without ExecutablePath is not an error —
        // explorer owns this tree, just skip what it is mid-writing.
        let name = match name {
            Ok(n) => n,
            Err(_) => continue,
        };
        let Ok(sub) = root.open_subkey_with_flags(&name, KEY_READ) else {
            continue;
        };
        let Ok(path) = sub.get_value::<String, _>("ExecutablePath") else {
            continue;
        };
        if path.eq_ignore_ascii_case(exe_path) {
            hits.push(name);
        }
    }
    if hits.is_empty() {
        return Ok(false);
    }
    let root_w = hkcu.open_subkey_with_flags(SETTINGS_SUBKEY, KEY_SET_VALUE)?;
    for name in &hits {
        let Ok(key) = root_w.open_subkey_with_flags(name, KEY_SET_VALUE) else {
            continue;
        };
        if let Err(e) = key.set_value("IsPromoted", &1u32) {
            log::warn!("[livebar] could not set IsPromoted on {name}: {e} — {PROMOTE_MANUAL}");
        }
    }
    Ok(true)
}

/// Promote THIS app's tray icon right after its creation (#147). One sync
/// attempt first (the common case — the key persists across runs), then a
/// bounded background retry for the first-ever registration whose key
/// explorer has not written yet. Returns after the sync attempt either way;
/// setup never blocks on explorer.
#[cfg(target_os = "windows")]
fn promote_tray_icon() {
    const RETRIES: usize = 20;
    const RETRY_EVERY: Duration = Duration::from_millis(500);
    let exe = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(e) => {
            log::warn!("[livebar] tray promotion skipped, cannot resolve the exe path: {e} — {PROMOTE_MANUAL}");
            return;
        }
    };
    if promote_and_log(&exe) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("livebar-promote".into())
        .spawn(move || {
            for _ in 0..RETRIES {
                std::thread::sleep(RETRY_EVERY);
                if promote_and_log(&exe) {
                    return;
                }
            }
            log::warn!("[livebar] no NotifyIconSettings key for {exe} yet — {PROMOTE_MANUAL}");
        });
    if let Err(e) = spawned {
        log::warn!("[livebar] promotion retry thread refused: {e} — {PROMOTE_MANUAL}");
    }
}

/// One attempt plus its outcome log. True = done (promoted, or a hard error
/// that must not be retried); false = no key yet, keep waiting.
#[cfg(target_os = "windows")]
fn promote_and_log(exe_path: &str) -> bool {
    match promote_tray_once(exe_path) {
        Ok(true) => {
            log::info!("[livebar] tray icon promoted to the taskbar (NotifyIconSettings\\IsPromoted=1 for {exe_path})");
            true
        }
        Ok(false) => false,
        Err(e) => {
            log::warn!("[livebar] could not promote the tray icon (registry): {e} — {PROMOTE_MANUAL}");
            true
        }
    }
}

// --- the app-facing half (tray, menu, panel lifecycle) -------------------------

/// The managed livebar state: the update inbox and the ONE persistent menu
/// whose CONTENT the rebuild mutates (Linux forbids replacing the menu).
pub struct LivebarState {
    pub inbox: MenuInbox,
    pub menu: Mutex<Option<LivebarMenu>>,
}

/// The persistent menu plus the dynamic items currently appended to it —
/// the rebuild's remove/re-append bookkeeping.
pub struct LivebarMenu {
    pub menu: Menu<Wry>,
    pub items: Vec<MenuItem<Wry>>,
}

impl Default for LivebarState {
    fn default() -> Self {
        Self {
            inbox: MenuInbox::default(),
            menu: Mutex::new(None),
        }
    }
}

/// Sync the tray with the `livebar.enabled` gate (B2's lifecycle AC): ON
/// creates the icon (idempotent), OFF removes it — none is left behind after
/// a runtime toggle off. Called at setup (the boot-time settings) and on
/// every `save_settings` write (the toggle's live image).
/// macOS routes to the NATIVE surface (livebar_macos): the status item +
/// popover replace the tray menu entirely there (PO 2026-12-19).
pub fn sync_tray(app: &AppHandle, enabled: bool) {
    if enabled {
        #[cfg(target_os = "macos")]
        crate::livebar_macos::ensure(app);
        #[cfg(not(target_os = "macos"))]
        ensure_tray(app);
    } else {
        #[cfg(target_os = "macos")]
        crate::livebar_macos::remove(app);
        #[cfg(not(target_os = "macos"))]
        remove_tray(app);
    }
}

/// Create the tray icon when absent. False = something refused (logged) —
/// the app runs fine without the tray, the Settings toggle can retry.
pub fn ensure_tray(app: &AppHandle) -> bool {
    if app.tray_by_id(TRAY_ID).is_some() {
        return true;
    }
    let Some(icon) = app.default_window_icon().cloned() else {
        log::warn!("[livebar] no default window icon to show in the tray");
        return false;
    };
    let menu = match build_menu(app, &menu_model(&[], &[])) {
        Ok((menu, _items)) => menu,
        Err(e) => {
            log::warn!("[livebar] menu build failed: {e}");
            return false;
        }
    };
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("umux Livebar")
        .menu(&menu)
        // Left click is OURS on mac/Windows/KDE: it shows the panel near the
        // cursor (the handler below). Right click still opens the native
        // menu everywhere; on GNOME the AppIndicator opens the menu on ANY
        // click and no icon event fires at all — exactly the documented
        // menu-only behavior.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            if let Some(click) = menu_event_payload(event.id().as_ref()) {
                let _ = app.emit(MENU_CLICK_EVENT, menu_click_json(&click));
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_panel(tray.app_handle());
            }
        });
    if cfg!(target_os = "macos") {
        // The mac menu-bar icon renders as a monochrome template (the
        // platform recolors it from the alpha channel).
        builder = builder.icon_as_template(true);
    }
    match builder.build(app) {
        Ok(_) => {
            // Park the menu for the rebuild path (Linux forbids replacing
            // the tray's menu — the content is what mutates).
            *state(app).menu.lock().expect("livebar menu lock") = Some(LivebarMenu {
                menu,
                items: Vec::new(),
            });
            // #147 diagnosis aid (PO 2026-12-14): creation is silent —
            // one info line makes "is the icon there at all?" answerable
            // from the dev console alone.
            log::info!("[livebar] tray icon created (id={TRAY_ID}) — left click opens the panel near the cursor, right click the menu");
            // #147: Windows tucks a fresh tray icon into the hidden-icons
            // chevron; promote our own icon out of it right here (Windows
            // only — mac's menu bar and GNOME's top bar have no such gate).
            #[cfg(target_os = "windows")]
            promote_tray_icon();
            true
        }
        Err(e) => {
            log::warn!("[livebar] tray build failed: {e}");
            false
        }
    }
}

/// Remove the tray icon (the OFF half of the lifecycle) and drop the parked
/// menu with it — nothing is left behind. The Windows promotion key (#147)
/// is deliberately NOT touched: de-promoting the icon stays the user's
/// choice, made in the taskbar settings.
pub fn remove_tray(app: &AppHandle) {
    if let Some(tray) = app.remove_tray_by_id(TRAY_ID) {
        drop(tray);
    }
    *state(app).menu.lock().expect("livebar menu lock") = None;
}

fn state(app: &AppHandle) -> &LivebarState {
    app.state::<LivebarState>().inner()
}

/// Build the persistent menu with the given items appended.
fn build_menu(app: &AppHandle, items: &[MenuItemSpec]) -> tauri::Result<(Menu<Wry>, Vec<MenuItem<Wry>>)> {
    let menu = Menu::new(app)?;
    let mut handles = Vec::with_capacity(items.len());
    for item in items {
        let handle = MenuItem::with_id(app, &item.id, &item.label, true, None::<&str>)?;
        menu.append(&handle)?;
        handles.push(handle);
    }
    Ok((menu, handles))
}

/// Rebuild the livebar's native mirror from a snapshot. macOS: the popover's
/// row list redraws (no tray menu exists there). Windows/Linux/GNOME: the
/// tray menu's content swaps — remove the previous dynamic items, append the
/// fresh model, "Open Livebar" last. A missing tray (the feature toggled
/// off) makes it a no-op: the push is accepted, the mirror has no surface.
pub fn rebuild_menu(app: &AppHandle, snapshot: &MenuSnapshot) {
    #[cfg(target_os = "macos")]
    {
        crate::livebar_macos::update(app, snapshot);
    }
    #[cfg(not(target_os = "macos"))]
    rebuild_tray_menu(app, snapshot);
}

/// The tray-menu rebuild body (macOS compiles the popover path instead —
/// that platform has no tray menu to rebuild).
#[cfg(not(target_os = "macos"))]
fn rebuild_tray_menu(app: &AppHandle, snapshot: &MenuSnapshot) {
    if app.tray_by_id(TRAY_ID).is_none() {
        return;
    }
    let mut guard = state(app).menu.lock().expect("livebar menu lock");
    let Some(parked) = guard.as_mut() else {
        return;
    };
    let items = menu_model(&snapshot.rows, &snapshot.segments);
    for old in &parked.items {
        if let Err(e) = parked.menu.remove(old) {
            log::warn!("[livebar] could not remove a stale menu item: {e}");
        }
    }
    let mut handles = Vec::with_capacity(items.len());
    for item in &items {
        match MenuItem::with_id(app, &item.id, &item.label, true, None::<&str>) {
            Ok(handle) => {
                if let Err(e) = parked.menu.append(&handle) {
                    log::warn!("[livebar] could not append a menu item: {e}");
                }
                handles.push(handle);
            }
            Err(e) => log::warn!("[livebar] could not build a menu item: {e}"),
        }
    }
    // Bookkeeping must match what the menu now holds — the fresh handles are
    // exactly what the NEXT rebuild removes.
    parked.items = handles;
}

/// The worker: one rebuild per burst. Spawned once at setup; the idle wait
/// is a parked condvar (no CPU cost), the process exit reclaims it.
pub fn spawn_menu_worker(app: AppHandle) {
    let spawned = std::thread::Builder::new()
        .name("livebar-menu".into())
        .spawn(move || {
            let state = state(&app);
            while state.inbox.wait_for_burst() {
                if let Some(snapshot) = state.inbox.take() {
                    rebuild_menu(&app, &snapshot);
                }
            }
        });
    if let Err(e) = spawned {
        log::warn!("[livebar] could not spawn the menu worker: {e}");
    }
}

// --- the panel window -----------------------------------------------------------

/// The panel window, built hidden on first use (the banner-window precedent:
/// built at setup so the first open paints instantly). Frameless,
/// always-on-top, skip-taskbar — never in the taskbar, per B2's AC.
/// Resizable since #153 (the page's corner grip drives the OS resize on
/// Windows, where a webview covers the frameless window's edge hit-tests),
/// floored at [`PANEL_MIN_LOGICAL_SIZE`].
#[cfg(not(target_os = "macos"))]
pub fn ensure_panel(app: &AppHandle) -> Option<tauri::WebviewWindow<Wry>> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    if let Some(win) = app.get_webview_window(WINDOW_LABEL) {
        return Some(win);
    }
    match WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App("livebar.html".into()))
        .title("umux Livebar")
        .decorations(false)
        .resizable(true)
        .min_inner_size(PANEL_MIN_LOGICAL_SIZE.0, PANEL_MIN_LOGICAL_SIZE.1)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .inner_size(PANEL_LOGICAL_SIZE.0, PANEL_LOGICAL_SIZE.1)
        .build()
    {
        Ok(win) => Some(win),
        Err(e) => {
            log::warn!("[livebar] panel window build failed: {e}");
            None
        }
    }
}

/// Show the panel near the cursor (Windows/KDE left click, the "Open
/// Livebar" item, and F6's own calls). macOS: the native popover instead.
pub fn show_panel(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        crate::livebar_macos::show(app);
    }
    #[cfg(not(target_os = "macos"))]
    show_panel_window(app);
}

/// The panel-window body (macOS shows the native popover instead — no
/// webview panel exists on that platform).
#[cfg(not(target_os = "macos"))]
fn show_panel_window(app: &AppHandle) {
    let Some(win) = ensure_panel(app) else { return };
    let cursor = app
        .cursor_position()
        .map(|p| (p.x, p.y))
        .unwrap_or((0.0, 0.0));
    let scale = win.scale_factor().unwrap_or(1.0);
    let panel = (PANEL_LOGICAL_SIZE.0 * scale, PANEL_LOGICAL_SIZE.1 * scale);
    let (x, y) = panel_origin(cursor, panel, monitor_bounds_at(app, cursor));
    let _ = win.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
    let _ = win.show();
    let _ = win.set_focus();
}

/// Hide the panel (Esc / outside click ride F6's page through the command).
/// macOS: the native popover's close.
pub fn hide_panel(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    crate::livebar_macos::hide(app);
    #[cfg(not(target_os = "macos"))]
    if let Some(win) = app.get_webview_window(WINDOW_LABEL) {
        let _ = win.hide();
    }
}

/// Show when hidden, hide when visible — the tray icon's left click.
/// macOS: the native popover's guarded toggle.
pub fn toggle_panel(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    crate::livebar_macos::toggle(app);
    #[cfg(not(target_os = "macos"))]
    {
        let visible = app
            .get_webview_window(WINDOW_LABEL)
            .and_then(|win| win.is_visible().ok())
            .unwrap_or(false);
        if visible {
            hide_panel(app);
        } else {
            show_panel(app);
        }
    }
}

/// The bounds the panel clamps into, as (x, y, width, height) in physical
/// px: the WORK AREA of the monitor the cursor sits on (#153) — the monitor
/// minus the taskbar (Win32 MonitorFromPoint + GetMonitorInfo's rcWork,
/// which tao/tauri expose as `Monitor::work_area`; mac's visibleFrame and
/// the platform equivalents) — with the bottom margin already subtracted,
/// so the panel never parks over the taskbar. Monitors are matched by their
/// FULL bounds (a cursor over the taskbar still belongs to that monitor);
/// a probe failure falls back to a 1080p primary at (0,0) and a degenerate
/// work area (a platform reporting none) falls back to the full monitor
/// bounds — the clamping math stays correct, only the guess degrades.
#[cfg(not(target_os = "macos"))]
fn monitor_bounds_at(app: &AppHandle, cursor: (f64, f64)) -> (f64, f64, f64, f64) {
    if let Ok(monitors) = app.available_monitors() {
        for monitor in monitors {
            let pos = monitor.position();
            let size = monitor.size();
            let (mx, my) = (pos.x as f64, pos.y as f64);
            let (mw, mh) = (size.width as f64, size.height as f64);
            if cursor.0 >= mx && cursor.0 < mx + mw && cursor.1 >= my && cursor.1 < my + mh {
                let wa = monitor.work_area();
                let (wx, wy) = (wa.position.x as f64, wa.position.y as f64);
                let (ww, wh) = (wa.size.width as f64, wa.size.height as f64);
                if ww > 0.0 && wh > 0.0 {
                    return (wx, wy, ww, (wh - PANEL_BOTTOM_MARGIN).max(0.0));
                }
                return (mx, my, mw, (mh - PANEL_BOTTOM_MARGIN).max(0.0));
            }
        }
    }
    (0.0, 0.0, 1920.0, (1080.0 - PANEL_BOTTOM_MARGIN).max(0.0))
}

// --- the invoke surface ----------------------------------------------------------

/// The frontend's snapshot push (F6's page mirrors the agent-status stream):
/// rows + the one segment config. Accepted even with the feature OFF (the
/// menu mirror simply has no surface) — the agent stream must never error
/// the page. N pushes inside one debounce tick → ONE menu rebuild.
#[tauri::command]
pub fn livebar_update(app: AppHandle, rows: Vec<LivebarRow>, segments: Vec<String>) {
    app.state::<LivebarState>()
        .inbox
        .push(MenuSnapshot { rows, segments });
}

/// Show the panel near the cursor (F6's "Open Livebar" event handler and
/// its row-click path when the main window is already up).
#[tauri::command]
pub fn livebar_show_panel(app: AppHandle) {
    show_panel(&app);
}

/// Hide the panel (F6's Esc / outside-click handlers).
#[tauri::command]
pub fn livebar_hide_panel(app: AppHandle) {
    hide_panel(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, unread: bool, cells: &[(&str, &str)]) -> LivebarRow {
        LivebarRow {
            id: id.into(),
            unread,
            status: "idle".into(),
            cells: cells
                .iter()
                .map(|(s, t)| LivebarCell {
                    segment: (*s).into(),
                    text: (*t).into(),
                })
                .collect(),
        }
    }

    fn row_with_status(id: &str, status: &str, cells: &[(&str, &str)]) -> LivebarRow {
        let mut r = row(id, false, cells);
        r.status = status.into();
        r
    }

    fn segments(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).into()).collect()
    }

    // AC: the pure menu-model builder — rows+config → items, with the
    // "Open Livebar" item ALWAYS last (zero rows included).
    #[test]
    fn menu_model_lists_rows_then_open_livebar_last() {
        let rows = [
            row("p1", false, &[("agent-status", "working")]),
            row("p2", false, &[("agent-status", "needs-attention")]),
        ];
        let model = menu_model(&rows, &segments(&["agent-status"]));

        assert_eq!(model.len(), 3);
        assert_eq!(model[0].id, "livebar-agent:p1");
        assert_eq!(model[1].id, "livebar-agent:p2");
        assert_eq!(
            model.last().map(|i| (i.id.as_str(), i.label.as_str())),
            Some((OPEN_ITEM_ID, OPEN_ITEM_LABEL)),
            "Open Livebar is always the LAST item"
        );

        // Zero agents: just the persistent item — the menu is never empty
        // (on Linux an empty menu can hide the icon).
        let model = menu_model(&[], &segments(&["agent-status"]));
        assert_eq!(model.len(), 1);
        assert_eq!(model[0].id, OPEN_ITEM_ID);
    }

    // AC: the label renders from the SHARED segment config — config order
    // wins, unknown names and blank cells are skipped, unread carries the
    // marker only while the config includes the unread segment.
    #[test]
    fn menu_labels_render_from_the_segment_config() {
        let agent_row = row(
            "p1",
            false,
            &[
                ("agent-status", "working"),
                ("workspace", "projekt"),
                ("folder", "~/code/projekt"),
                ("unread-junk", "ignored"),
            ],
        );

        // The default row: Agent Status | Workspace | Folder, IN CONFIG ORDER.
        let label = row_label(&agent_row, &segments(&["agent-status", "workspace", "folder"]));
        assert_eq!(label, "working | projekt | ~/code/projekt");

        // Reordering the config reorders the label (one config, three
        // surfaces — the panel and the Settings preview render the same).
        let label = row_label(&agent_row, &segments(&["folder", "agent-status"]));
        assert_eq!(label, "~/code/projekt | working");

        // Unknown names and blank cells drop out; nothing at all → "Agent".
        let label = row_label(&agent_row, &segments(&["time-running", "tab", "git-branch"]));
        assert_eq!(label, "Agent");
        let blank = row("p1", false, &[("workspace", "   ")]);
        assert_eq!(row_label(&blank, &segments(&["workspace"])), "Agent");

        // Unread: the marker only while the config renders the segment.
        let unread_row = row("p2", true, &[("workspace", "projekt")]);
        assert_eq!(row_label(&unread_row, &segments(&["workspace", "unread"])), "● projekt");
        assert_eq!(
            row_label(&unread_row, &segments(&["workspace"])),
            "projekt",
            "no marker when the config lacks the unread segment"
        );
    }

    // AC: menu item click and "Open Livebar" click emit the DOCUMENTED
    // events with the row id payload — the ids round-trip through the model.
    #[test]
    fn menu_event_payload_round_trips_the_model_ids() {
        let model = menu_model(
            &[row("panel-42", false, &[("agent-status", "working")])],
            &segments(&["agent-status"]),
        );
        for item in &model {
            let payload = menu_event_payload(&item.id).expect("every model id parses");
            match payload {
                MenuClick::Agent { panel_id } => assert_eq!(panel_id, "panel-42"),
                MenuClick::Open => assert_eq!(item.id, OPEN_ITEM_ID),
            }
        }
        // Unknown / stale ids answer None — never a guessed payload.
        assert_eq!(menu_event_payload("something-else"), None);
        assert_eq!(menu_event_payload("livebar-agent:"), None);
    }

    // AC: the event SHAPE — the exact wire JSON the F6 listener consumes.
    #[test]
    fn menu_click_json_has_the_documented_shape() {
        let agent = serde_json::to_value(MenuClick::Agent {
            panel_id: "panel-42".into(),
        })
        .unwrap();
        assert_eq!(agent, serde_json::json!({ "kind": "agent", "panelId": "panel-42" }));

        let open = serde_json::to_value(MenuClick::Open).unwrap();
        assert_eq!(open, serde_json::json!({ "kind": "open" }));
    }

    // AC: coalescing — N pushes inside one tick collapse into the LAST
    // snapshot, and the slot drains ONCE (the worker's rebuild is one per
    // burst; the second take answers None until a new push lands).
    #[test]
    fn inbox_collapses_a_burst_into_one_pending_snapshot() {
        let inbox = MenuInbox::default();
        for n in 1..=5 {
            inbox.push(MenuSnapshot {
                rows: vec![row(&format!("p{n}"), false, &[("agent-status", "working")])],
                segments: segments(&["agent-status"]),
            });
        }
        let built = inbox.take().expect("one rebuild is owed");
        assert_eq!(built.rows.len(), 1);
        assert_eq!(built.rows[0].id, "p5", "the LAST snapshot of the burst wins");
        assert!(
            inbox.take().is_none(),
            "the slot drains once — no second rebuild per burst"
        );
        // A later push starts a fresh burst.
        inbox.push(MenuSnapshot {
            rows: vec![row("p9", false, &[])],
            segments: segments(&["agent-status"]),
        });
        assert_eq!(inbox.take().expect("fresh burst pending").rows[0].id, "p9");
    }

    // AC (mac popover): the native surface's content model — one row spec per
    // snapshot row, in order, each carrying the PANEL id (the click payload),
    // the unread flag, the STATUS string (the dot + status coloring: working
    // amber pulse, needs-attention blue) and the CELLS VERBATIM (the popover
    // styles per segment — status colored, workspace bright, others dim,
    // time-running right-aligned — so the joined label is not enough here).
    // Zero rows = an empty model: the glue renders the placeholder, the model
    // never invents one.
    #[test]
    fn popover_model_maps_rows_to_row_specs() {
        let rows = [
            row_with_status("p1", "working", &[("agent-status", "working"), ("workspace", "projekt")]),
            row("p2", true, &[("agent-status", "needs input")]),
        ];
        let specs = popover_rows(&rows);
        assert_eq!(specs.len(), 2);
        assert_eq!(specs[0].id, "p1");
        assert_eq!(specs[0].status, "working", "the status rides for the dot + coloring");
        assert!(!specs[0].unread);
        assert_eq!(specs[0].cells.len(), 2, "cells ride verbatim, in order");
        assert_eq!(specs[0].cells[0].segment, "agent-status");
        assert_eq!(specs[0].cells[1].text, "projekt");
        assert_eq!(specs[1].id, "p2");
        assert!(specs[1].unread);

        // Zero agents: an empty model — the placeholder is the glue's job.
        assert!(popover_rows(&[]).is_empty());
    }

    // The panel origin: below-right of the cursor, clamped into the monitor,
    // flipped above when the bottom would overflow.
    #[test]
    fn panel_origin_follows_the_cursor_and_clamps() {
        // Room below-right: sits at the cursor + the edge gap.
        assert_eq!(
            panel_origin((100.0, 100.0), (340.0, 240.0), (0.0, 0.0, 1920.0, 1080.0)),
            (108.0, 108.0)
        );
        // Bottom overflow: flips ABOVE the cursor.
        assert_eq!(
            panel_origin((100.0, 1040.0), (340.0, 240.0), (0.0, 0.0, 1920.0, 1080.0)),
            (108.0, 1040.0 - 240.0 - 8.0)
        );
        // Right overflow: clamps to the right edge minus the panel + gap.
        assert_eq!(
            panel_origin((1800.0, 100.0), (340.0, 240.0), (0.0, 0.0, 1920.0, 1080.0)),
            (1920.0 - 340.0 - 8.0, 108.0)
        );
        // A monitor with an offset (the tray on the secondary screen): the
        // clamp stays inside THAT monitor's bounds — the cursor sits near
        // the secondary's right edge, so the panel pulls left, and the
        // bottom overflow flips above the cursor.
        assert_eq!(
            panel_origin((-200.0, 900.0), (340.0, 240.0), (-1920.0, 0.0, 1920.0, 1080.0)),
            (-1920.0 + 1920.0 - 340.0 - 8.0, 900.0 - 240.0 - 8.0)
        );
        // Panel taller than the screen: nothing fits, the top-edge clamp
        // keeps at least the header visible, never a negative origin.
        let (x, y) = panel_origin((100.0, 500.0), (340.0, 2000.0), (0.0, 0.0, 1920.0, 1080.0));
        assert_eq!((x, y), (108.0, 0.0));
    }
}
