// livebar_macos — the macOS Livebar's NATIVE surface (PO 2026-12-19).
//
// On macOS the tray menu is RETIRED: one click on the status item opens ONE
// thing — the native NSPopover, the same system affordance other apps use
// (arrow pointing at the icon, blur material, an outside click closes it).
// The old frameless webview panel never gets built here (see livebar.rs's
// cfg routing), and the menu's "Open Livebar" item — the duplicate affordance
// the PO called out — does not exist on macOS. Windows/Linux/GNOME keep the
// livebar.rs tray + native menu + panel window untouched.
//
// What this module owns:
//   - the NSStatusItem (template icon — the same default window icon the
//     tray used, monochrome like v2.0.0 shipped, scaled to 18×18 pt);
//   - the transient NSPopover anchored to the status button, whose rows are
//     [`LivebarRowView`]s: a status dot (working = pulsing amber,
//     needs-attention = static blue, idle = gray — the app's chip palette),
//     the segment cells as an attributed line (status in its state color,
//     workspace bright, others dim) and the time RIGHT-aligned (the Settings
//     preview's layout — PO 2026-12-19);
//   - the row-click → `livebar_menu_click` {kind:"agent", panelId} emit, the
//     SAME payload the tray menu emits — the main window's jump listener is
//     untouched;
//   - the "No agents running" placeholder (an empty livebar is a correct
//     state, #153's rule carried over).
//
// Design notes (the assumptions this glue encodes):
//   - Transient behavior covers the old panel's blur-close for free; Esc
//     closes a transient popover natively too.
//   - THE REOPEN GUARD: a transient popover closes BEFORE the status
//     button's action fires (the click is an outside click), so a naive
//     `if shown → close else → show` toggle would REOPEN it — the classic
//     popover bug. The delegate stamps `popoverDidClose`; the button action
//     suppresses the open when the close landed <80ms ago (both happen
//     back-to-back in one click; two human clicks inside 80ms are not a
//     thing). The threshold is the one magic number this module carries.
//   - THE SIZE PUSH: the popover does NOT follow a preferredContentSize
//     change made while it is shown (HITL 2026-12-19: the window stayed at
//     the placeholder height and clipped the list to one row). Every redraw
//     therefore `setContentSize`s the popover explicitly.
//   - COLORS mirror the app palette (app.css `--accent` / `--status-working`
//     / text tiers) — the chip look Adam asked to carry over. The popover
//     renders on the SYSTEM material: in macOS light mode these app-dark
//     hexes would sit on a light surface (v1: the PO runs dark; revisit on
//     request).
//   - The unread state rides the status visual (a waiting agent is
//     needs-attention in practice); the menu keeps its "● " prefix rule.
//
// Threading: every AppKit touch happens on the main thread. Entry points
// hop through `run_on_main`; the state mutex is only ever taken inside those
// hops (or setup, which the event loop runs on main) — the unsafe Send impl
// exists so the static can hold main-thread-only Retaineds, the invariant
// lives at the call sites.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, AnyThread, DeclaredClass, MainThreadOnly};
use objc2_app_kit::{
    NSBitmapImageRep, NSColor, NSEvent, NSFont, NSImage, NSLineBreakMode, NSPopover,
    NSPopoverBehavior, NSPopoverDelegate, NSStatusBar, NSStatusItem, NSTextAlignment, NSTextField,
    NSView, NSViewController,
};
use objc2_foundation::{
    MainThreadMarker, NSObjectProtocol, NSMutableAttributedString, NSNumber, NSNotification,
    NSPoint, NSRange, NSRectEdge, NSString,
};
use objc2_quartz_core::{CABasicAnimation, CAMediaTiming};
use tauri::{AppHandle, Emitter};

use crate::livebar::{
    menu_click_json, popover_rows, LivebarCell, MenuClick, MenuSnapshot, MENU_CLICK_EVENT,
};

/// The popover's content width (pt): the same number the old panel shipped
/// (`PANEL_LOGICAL_SIZE.0`), so the two surfaces read the same.
const POPOVER_WIDTH: f64 = 340.0;
/// One row's height and the content's vertical padding.
const ROW_HEIGHT: f64 = 26.0;
const PADDING: f64 = 8.0;
/// The reopen guard window (see the module doc): a transient close fired by
/// the status click lands back-to-back with the button's action.
const REOPEN_GUARD_MS: i64 = 80;

// The app chip palette (app.css, verbatim hexes):
//   --accent #6aa0ff / --status-working #e0a832 / --text #e6e9ef /
//   --text-dim #8b93a4 / --text-faint #5b6373. Keep in sync with
//   livebar.html's dot classes (the Windows/Linux panel twin).
const COLOR_ACCENT: (f64, f64, f64) =
    (0x6a as f64 / 255.0, 0xa0 as f64 / 255.0, 0xff as f64 / 255.0);
const COLOR_WORKING: (f64, f64, f64) =
    (0xe0 as f64 / 255.0, 0xa8 as f64 / 255.0, 0x32 as f64 / 255.0);
const COLOR_TEXT: (f64, f64, f64) =
    (0xe6 as f64 / 255.0, 0xe9 as f64 / 255.0, 0xef as f64 / 255.0);
const COLOR_TEXT_DIM: (f64, f64, f64) =
    (0x8b as f64 / 255.0, 0x93 as f64 / 255.0, 0xa4 as f64 / 255.0);
const COLOR_TEXT_FAINT: (f64, f64, f64) =
    (0x5b as f64 / 255.0, 0x63 as f64 / 255.0, 0x73 as f64 / 255.0);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// --- the action target (status button) ----------------------------------------

struct TargetIvars {
    app: AppHandle,
    /// `popoverDidClose`'s timestamp — the reopen guard's read side.
    last_close_ms: AtomicI64,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = TargetIvars]
    struct LivebarTarget;

    unsafe impl NSObjectProtocol for LivebarTarget {}

    impl LivebarTarget {
        // The status button: toggle the popover, honoring the reopen guard.
        #[unsafe(method(toggleLivebarPopover:))]
        unsafe fn toggle(&self, _sender: *mut AnyObject) {
            let app = self.ivars().app.clone();
            let last_close = self.ivars().last_close_ms.load(Ordering::Relaxed);
            let now = now_ms();
            // A close stamped in the last REOPEN_GUARD_MS was THIS click's
            // transient close — do not reopen what the user just closed.
            let suppressed = now - last_close < REOPEN_GUARD_MS && last_close > 0;
            run_on_main(&app, move |mtm| toggle_on_main(mtm, suppressed));
        }
    }

    // The popover's delegate: stamp every close so the status button can tell
    // "my own click closed it" from "the user clicked elsewhere".
    unsafe impl NSPopoverDelegate for LivebarTarget {
        #[unsafe(method(popoverDidClose:))]
        unsafe fn popover_did_close(&self, _notification: &NSNotification) {
            self.ivars().last_close_ms.store(now_ms(), Ordering::Relaxed);
        }
    }
);

impl LivebarTarget {
    fn new(mtm: MainThreadMarker, app: AppHandle) -> Retained<Self> {
        let target = mtm
            .alloc::<Self>()
            .set_ivars(TargetIvars {
                app,
                last_close_ms: AtomicI64::new(0),
            });
        unsafe { msg_send![super(target), init] }
    }
}

/// The row-click emit, shared by every clickable row surface: the SAME
/// payload a tray-menu agent item emits, then close (the row-click
/// convention the panel page followed).
fn emit_row_jump(app: &AppHandle, panel_id: String) {
    let _ = app.emit(
        MENU_CLICK_EVENT,
        menu_click_json(&MenuClick::Agent { panel_id }),
    );
    run_on_main(app, |mtm| hide_on_main(mtm));
}

// --- the row view (the whole row is the click surface) --------------------------

struct RowIvars {
    app: AppHandle,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = RowIvars]
    struct LivebarRowView;

    unsafe impl NSObjectProtocol for LivebarRowView {}

    impl LivebarRowView {
        #[unsafe(method(mouseDown:))]
        unsafe fn mouse_down(&self, _event: &NSEvent) {
            let app = self.ivars().app.clone();
            // The identifier carries the panel id (the click payload),
            // mirroring the menu-item id convention — sent by name, since the
            // identifier property is a protocol method on NSView.
            let id: Option<Retained<NSString>> = unsafe { msg_send![self, identifier] };
            let Some(id) = id else { return };
            let id = id.to_string();
            if id.is_empty() {
                return;
            }
            emit_row_jump(&app, id);
        }

        // The row answers EVERY hit inside its bounds — the text labels it
        // hosts must not eat clicks (an AppKit label hit-tests to itself, and
        // a click on the text would otherwise do nothing). hitTest returns a
        // NON-retained pointer (the AppKit convention), so the raw-pointer
        // override is the honest shape — and the only one MainThreadOnly
        // classes encode.
        #[unsafe(method(hitTest:))]
        unsafe fn hit_test(&self, point: NSPoint) -> *mut NSView {
            let inner: *mut NSView = unsafe { msg_send![super(self), hitTest: point] };
            if inner.is_null() {
                std::ptr::null_mut()
            } else {
                self as *const Self as *mut NSView
            }
        }
    }
);

impl LivebarRowView {
    fn new(mtm: MainThreadMarker, app: AppHandle) -> Retained<Self> {
        let row = mtm.alloc::<Self>().set_ivars(RowIvars { app });
        let frame = objc2_foundation::NSRect::new(
            objc2_foundation::NSPoint::new(0.0, 0.0),
            objc2_foundation::NSSize::new(0.0, 0.0),
        );
        unsafe { msg_send![super(row), initWithFrame: frame] }
    }
}

// --- the main-thread-only state -----------------------------------------------

/// Everything the surface holds. The AppKit objects are MainThreadOnly (the
/// type system refuses cross-thread moves); this wrapper exists only so the
/// static below can exist — every access is inside a main-thread hop.
struct MacLivebar {
    item: Retained<NSStatusItem>,
    popover: Retained<NSPopover>,
    content: Retained<NSViewController>,
    /// The action target's OWNER ANCHOR. AppKit's target/action and delegate
    /// conventions do NOT retain the target — this field is the single strong
    /// reference keeping `LivebarTarget` alive while the surface exists.
    /// HITL 2026-12-19: dropping it (a "never read" cleanup) deallocated the
    /// target right after setup — the icon stayed but every click died
    /// silently. Never remove this field.
    #[allow(dead_code)]
    target: Retained<LivebarTarget>,
    /// The icon's raw bytes — `initWithBitmapDataPlanes` reads IN PLACE, so
    /// this must outlive the image representation (see ensure_on_main).
    _icon_rgba: Vec<u8>,
}

// SAFETY: the contained Retaineds are MainThreadOnly; the mutex is taken ONLY
// on the main thread (every accessor goes through `run_on_main`, and setup
// runs on main). Nothing can dereference the objects off-main.
unsafe impl Send for MacLivebar {}
unsafe impl Sync for MacLivebar {}

static STATE: Mutex<Option<MacLivebar>> = Mutex::new(None);

/// Run `f` on the main thread with a MainThreadMarker (we ARE on main there).
/// A refused hop is the app shutting down — nothing to surface to a user.
/// The body runs under `catch_unwind`: the hop executes inside the runloop's
/// C callback, where a Rust panic CANNOT unwind ("panic in a function that
/// cannot unwind" aborts the process, HITL 2026-12-19). A UI-glue bug must
/// log, not kill the app.
fn run_on_main(app: &AppHandle, f: impl FnOnce(MainThreadMarker) + Send + 'static) {
    let _ = app.run_on_main_thread(move || {
        // run_on_main_thread executes the closure on the main thread, so the
        // marker is honest (None only if AppKit itself is gone).
        if let Some(mtm) = MainThreadMarker::new() {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(mtm)));
            if let Err(payload) = result {
                let msg = payload
                    .downcast_ref::<&str>()
                    .map(|s| (*s).to_string())
                    .or_else(|| payload.downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "<non-string panic>".into());
                log::warn!("[livebar] main-thread hop panicked (app kept alive): {msg}");
            }
        }
    });
}

// --- the app-facing surface (called from livebar.rs's cfg routing) ------------

/// Create the status item + popover when absent. Idempotent.
pub fn ensure(app: &AppHandle) {
    // A clone per hop: the closure must own its handle ('static).
    let app2 = app.clone();
    run_on_main(app, move |mtm| ensure_on_main(&app2, mtm));
}

fn ensure_on_main(app: &AppHandle, mtm: MainThreadMarker) {
    {
        let guard = STATE.lock().expect("livebar macos state lock");
        if guard.is_some() {
            return;
        }
    }
    let Some(icon) = app.default_window_icon().cloned() else {
        log::warn!("[livebar] no default window icon for the menu bar item");
        return;
    };
    let (iw, ih) = (icon.width() as usize, icon.height() as usize);
    let icon_rgba = icon.rgba().to_vec();

    // The menu-bar icon, monochrome template (the platform recolors from the
    // alpha channel — v2.0.0's tray convention carried over).
    let image = NSImage::initWithSize(
        NSImage::alloc(),
        objc2_foundation::NSSize::new(iw as f64, ih as f64),
    );
    let mut plane = icon_rgba.as_ptr() as *mut u8;
    let planes: *mut *mut u8 = &mut plane;
    // SAFETY: `planes` points at our Vec's buffer, which lives in the state
    // below for as long as this representation does; the dimensions and the
    // 8-bpc RGBA layout match the bytes exactly.
    let rep = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            planes,
            iw as _,
            ih as _,
            8,
            4,
            true,
            false,
            &NSString::from_str("NSDeviceRGBColorSpace"),
            (iw * 4) as _,
            32,
        )
    };
    let Some(rep) = rep else {
        log::warn!("[livebar] the menu-bar icon representation failed to build");
        return;
    };
    image.addRepresentation(&rep);
    // The default window icon ships at its pixel size (a square far larger
    // than the bar) — a status item sized to it fills half the menu bar
    // (HITL 2026-12-19). Scale the POINTS size down to the standard menu-bar
    // glyph; the bitmap stays, the render is 18×18 pt.
    image.setSize(objc2_foundation::NSSize::new(18.0, 18.0));
    image.setTemplate(true);

    let item = NSStatusBar::systemStatusBar()
        .statusItemWithLength(objc2_app_kit::NSSquareStatusItemLength);
    let Some(button) = item.button(mtm) else {
        log::warn!("[livebar] the status item has no button (bar space exhausted?)");
        return;
    };
    button.setImage(Some(&image));
    button.setToolTip(Some(&NSString::from_str("umux Livebar")));
    let target = LivebarTarget::new(mtm, app.clone());
    // SAFETY: target/action wiring on a live status button, on the main thread.
    unsafe {
        button.setTarget(Some(&target));
        button.setAction(Some(sel!(toggleLivebarPopover:)));
    }

    let popover = NSPopover::new(mtm);
    popover.setBehavior(NSPopoverBehavior::Transient);
    let content: Retained<NSViewController> =
        unsafe { msg_send![NSViewController::alloc(mtm), init] };
    let empty = NSView::initWithFrame(
        NSView::alloc(mtm),
        objc2_foundation::NSRect::new(
            objc2_foundation::NSPoint::new(0.0, 0.0),
            objc2_foundation::NSSize::new(POPOVER_WIDTH, PADDING * 2.0 + 22.0),
        ),
    );
    content.setView(&empty);
    popover.setContentViewController(Some(&content));
    // The target implements NSPopoverDelegate and is main-thread-only.
    popover.setDelegate(Some(ProtocolObject::from_ref(&*target)));
    // THE OWNER ANCHOR — the single strong reference keeping the surface
    // alive. AppKit's target/action and delegate conventions do NOT retain:
    // without this insert the target (and the popover with it) deallocated
    // the moment this function returned — the icon stayed in the bar but
    // every click was a use-after-free, STATE stayed empty forever, and
    // update/show/hide/remove all became silent no-ops (v2.0.2 field
    // report, 2026-12-19).
    STATE.lock().expect("livebar macos state lock").replace(MacLivebar {
        item: item.clone(),
        popover: popover.clone(),
        content: content.clone(),
        target,
        _icon_rgba: icon_rgba,
    });
    // DIAGNOSTIC (HITL 2026-12-19, remove before ship): catch the foreign
    // exception AT ITS SOURCE and log the reason — an NSException unwinding
    // into Rust frames aborts the whole process (Rust cannot catch foreign
    // exceptions at its own boundaries).
    match objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
        draw_rows(mtm, &popover, &content, app, &[]);
    })) {
        Ok(()) => {}
        Err(exc) => {
            let exc = exc.unwrap();
            // Display prints the exception's name + reason verbatim.
            log::warn!("[livebar] ObjC exception during startup draw: {exc}");
        }
    }

    log::info!("[livebar] native menu-bar item created — one click opens the popover (transient, no tray menu on macOS)");
}

/// Remove the status item and drop the popover with it. Nothing is left
/// behind (the OFF half of the Settings toggle's lifecycle).
pub fn remove(app: &AppHandle) {
    run_on_main(app, |_mtm| {
        if let Some(handles) = STATE.lock().expect("livebar macos state lock").take() {
            if handles.popover.isShown() {
                handles.popover.close();
            }
            NSStatusBar::systemStatusBar().removeStatusItem(&handles.item);
            log::info!("[livebar] native menu-bar item removed");
        }
    });
}

/// The worker's rebuild path: redraw the row list from the snapshot (the
/// mirror's macOS destination — there is no tray menu to rebuild here).
pub fn update(app: &AppHandle, snapshot: &MenuSnapshot) {
    let specs = popover_rows(&snapshot.rows);
    let app2 = app.clone();
    run_on_main(app, move |mtm| {
        let guard = STATE.lock().expect("livebar macos state lock");
        let Some(handles) = guard.as_ref() else {
            return;
        };
        // DIAGNOSTIC (HITL 2026-12-19, remove before ship): same catch as the
        // startup draw — the reason lands in the log instead of aborting.
        match objc2::exception::catch(std::panic::AssertUnwindSafe(|| {
            draw_rows(mtm, &handles.popover, &handles.content, &app2, &specs);
        })) {
            Ok(()) => {}
            Err(exc) => {
                let exc = exc.unwrap();
                // Display prints the exception's name + reason verbatim.
                log::warn!("[livebar] ObjC exception during draw: {exc}");
            }
        }
    });
}

/// Show the popover (an explicit Rust path — the 'open' jump events; no-op
/// when already shown or the surface is off).
pub fn show(app: &AppHandle) {
    run_on_main(app, show_on_main);
}

/// Hide the popover.
pub fn hide(app: &AppHandle) {
    run_on_main(app, hide_on_main);
}

/// Toggle (the Rust command path; the status button has its OWN guarded
/// toggle in the action target).
pub fn toggle(app: &AppHandle) {
    run_on_main(app, |mtm| toggle_on_main(mtm, false));
}

// --- main-thread helpers (STATE accessors) -------------------------------------

fn show_on_main(mtm: MainThreadMarker) {
    let guard = STATE.lock().expect("livebar macos state lock");
    let Some(handles) = guard.as_ref() else {
        return;
    };
    if handles.popover.isShown() {
        return;
    }
    let Some(button) = handles.item.button(mtm) else {
        return;
    };
    let bounds = button.bounds();
    handles
        .popover
        .showRelativeToRect_ofView_preferredEdge(bounds, &button, NSRectEdge::MaxY);
}

fn hide_on_main(_mtm: MainThreadMarker) {
    let guard = STATE.lock().expect("livebar macos state lock");
    if let Some(handles) = guard.as_ref() {
        if handles.popover.isShown() {
            handles.popover.close();
        }
    }
}

fn toggle_on_main(mtm: MainThreadMarker, suppressed: bool) {
    let guard = STATE.lock().expect("livebar macos state lock");
    let Some(handles) = guard.as_ref() else {
        return;
    };
    if handles.popover.isShown() {
        handles.popover.close();
        return;
    }
    if suppressed {
        return;
    }
    drop(guard);
    show_on_main(mtm);
}

// --- the content (dot + colored line + right-aligned time) ----------------------

/// The state's dot + status-text visuals: color and whether the dot pulses.
/// The app chips: working = pulsing amber, needs-attention = static blue
/// (+ semibold text), idle = gray.
fn status_visuals(status: &str) -> ((f64, f64, f64), bool) {
    match status {
        "working" => (COLOR_WORKING, true),
        "needs-attention" => (COLOR_ACCENT, false),
        _ => (COLOR_TEXT_FAINT, false),
    }
}

/// Build the row's colored line as attributed text: the agent-status cell in
/// its state color (semibold for needs-attention, like the chips), the
/// workspace bright, every other segment dim — joined with dim " | "
/// separators, in the snapshot's cell order. The time-running cell does NOT
/// join this line: it renders right-aligned in its own field.
fn styled_row_text(cells: &[LivebarCell], status: &str) -> Retained<NSMutableAttributedString> {
    // (text, color, bold) parts; the separators live between parts.
    let mut parts: Vec<(String, (f64, f64, f64), bool)> = Vec::new();
    for cell in cells {
        if cell.text.is_empty() || cell.segment == "time-running" {
            // Blank cells render nothing (no folder / no git — the shared
            // renderer's rule); the time goes to its own right field.
            continue;
        }
        let (color, bold) = match cell.segment.as_str() {
            "agent-status" => match status {
                "needs-attention" => (COLOR_ACCENT, true),
                "working" => (COLOR_WORKING, false),
                _ => (COLOR_TEXT_DIM, false),
            },
            "workspace" => (COLOR_TEXT, false),
            _ => (COLOR_TEXT_DIM, false),
        };
        parts.push((cell.text.clone(), color, bold));
    }

    // Assemble the full string + per-part ranges. NSRange counts UTF-16
    // units, not bytes — workspace names are user text.
    let mut full = String::new();
    let mut pieces: Vec<((f64, f64, f64), bool, usize, usize)> = Vec::new(); // (color, bold, utf16 start, utf16 len)
    for (i, (text, color, bold)) in parts.iter().enumerate() {
        if i > 0 {
            full.push_str(" | ");
        }
        let start = full.encode_utf16().count();
        let len = text.encode_utf16().count();
        full.push_str(text);
        pieces.push((*color, *bold, start, len));
    }
    if full.is_empty() {
        // A config that yields nothing still gets a label (the menu falls
        // back to "Agent" — the popover mirrors with a bare word).
        full.push_str("Agent");
        pieces.push((COLOR_TEXT_DIM, false, 0, 5));
    }

    let s = NSMutableAttributedString::initWithString(
        NSMutableAttributedString::alloc(),
        &NSString::from_str(&full),
    );
    let base_font = NSFont::systemFontOfSize(12.0);
    let semibold_font = NSFont::systemFontOfSize_weight(12.0, 0.3); // the chip weight
    // The raw attribute-name constants: NSForegroundColorAttributeName's
    // runtime value is "NSColor", NSFontAttributeName's is "NSFont".
    let color_key = NSString::from_str("NSColor");
    let font_key = NSString::from_str("NSFont");
    for (color, bold, start, len) in pieces {
        if len == 0 {
            continue;
        }
        let ns_color = NSColor::colorWithSRGBRed_green_blue_alpha(color.0, color.1, color.2, 1.0);
        let font = if bold { &semibold_font } else { &base_font };
        let range = NSRange::new(start, len);
        unsafe {
            s.addAttribute_value_range(&color_key, &ns_color, range);
            s.addAttribute_value_range(&font_key, font, range);
        }
    }
    s
}

/// Redraw the popover's column: one [`LivebarRowView`] per spec (dot + colored
/// line + right-aligned time), the placeholder when empty. Frames are set
/// directly — no layout engine; the popover is sized explicitly at the end
/// (see the SIZE PUSH note in the module doc). AppKit's y axis grows upward:
/// row 0 lands at the top.
fn draw_rows(
    mtm: MainThreadMarker,
    popover: &NSPopover,
    content: &NSViewController,
    app: &AppHandle,
    specs: &[crate::livebar::PopoverRowSpec],
) {
    let view = content.view();
    for old in view.subviews() {
        old.removeFromSuperview();
    }
    let width = POPOVER_WIDTH;
    let height = if specs.is_empty() {
        PADDING * 2.0 + 22.0
    } else {
        PADDING * 2.0 + (specs.len() as f64) * ROW_HEIGHT
    };

    if specs.is_empty() {
        let placeholder =
            NSTextField::labelWithString(&NSString::from_str("No agents running"), mtm);
        placeholder.setFont(Some(&NSFont::systemFontOfSize(12.0)));
        placeholder.setTextColor(Some(&NSColor::secondaryLabelColor()));
        placeholder.setFrame(objc2_foundation::NSRect::new(
            objc2_foundation::NSPoint::new(12.0, PADDING),
            objc2_foundation::NSSize::new(width - 24.0, 18.0),
        ));
        view.addSubview(&placeholder);
    } else {
        let total = specs.len() as f64;
        for (i, spec) in specs.iter().enumerate() {
            let y = PADDING + (total - 1.0 - i as f64) * ROW_HEIGHT;
            let row = LivebarRowView::new(mtm, app.clone());
            let _: () = unsafe {
                msg_send![&*row, setIdentifier: &*NSString::from_str(&spec.id)]
            };
            row.setFrame(objc2_foundation::NSRect::new(
                objc2_foundation::NSPoint::new(6.0, y),
                objc2_foundation::NSSize::new(width - 12.0, ROW_HEIGHT),
            ));

            // The status dot — its color (and pulse) is the state's.
            let (dot_color, pulse) = status_visuals(&spec.status);
            let dot = NSTextField::labelWithString(&NSString::from_str("●"), mtm);
            dot.setFont(Some(&NSFont::systemFontOfSize(9.0)));
            dot.setTextColor(Some(&NSColor::colorWithSRGBRed_green_blue_alpha(
                dot_color.0, dot_color.1, dot_color.2, 1.0,
            )));
            dot.setFrame(objc2_foundation::NSRect::new(
                objc2_foundation::NSPoint::new(6.0, (ROW_HEIGHT - 14.0) / 2.0),
                objc2_foundation::NSSize::new(12.0, 14.0),
            ));
            if pulse {
                dot.setWantsLayer(true);
                if let Some(layer) = dot.layer() {
                    // The chip pulse (app.css agent-dot-pulse): 1.6s
                    // ease-in-out, opacity 1 → 0.35 → 1. An autoreversing
                    // 0.8s CAAnimation is the same curve. The factory MUST be
                    // CABasicAnimation's own — the inherited
                    // CAPropertyAnimation::animationWithKeyPath produces a
                    // BASE CAPropertyAnimation, and setFromValue on it is an
                    // unrecognized selector (the HITL 2026-12-19 abort).
                    let anim =
                        CABasicAnimation::animationWithKeyPath(Some(&NSString::from_str("opacity")));
                    unsafe {
                        anim.setFromValue(Some(&NSNumber::numberWithDouble(1.0)));
                        anim.setToValue(Some(&NSNumber::numberWithDouble(0.35)));
                    }
                    anim.setDuration(0.8);
                    anim.setAutoreverses(true);
                    anim.setRepeatCount(f32::INFINITY);
                    layer.addAnimation_forKey(
                        &anim,
                        Some(&NSString::from_str("livebar-dot-pulse")),
                    );
                }
            }
            row.addSubview(&dot);

            // The colored line (status + segments; time excluded — it goes
            // right).
            let line = NSTextField::labelWithString(&NSString::from_str(""), mtm);
            line.setAttributedStringValue(&styled_row_text(&spec.cells, &spec.status));
            line.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
            line.setFrame(objc2_foundation::NSRect::new(
                objc2_foundation::NSPoint::new(20.0, (ROW_HEIGHT - 16.0) / 2.0),
                objc2_foundation::NSSize::new(width - 20.0 - 64.0, 16.0),
            ));
            row.addSubview(&line);

            // The time — right edge, bright (the PO flipped it from faint:
            // "kolor czasu wez na bialy bo sie wtapia", HITL 2026-12-19),
            // tabular digits.
            let time_text = spec
                .cells
                .iter()
                .find(|c| c.segment == "time-running" && !c.text.is_empty());
            if let Some(t) = time_text {
                let time = NSTextField::labelWithString(&NSString::from_str(&t.text), mtm);
                time.setFont(Some(&NSFont::monospacedDigitSystemFontOfSize_weight(11.0, 0.0)));
                time.setTextColor(Some(&NSColor::colorWithSRGBRed_green_blue_alpha(
                    COLOR_TEXT.0, COLOR_TEXT.1, COLOR_TEXT.2, 1.0,
                )));
                time.setAlignment(NSTextAlignment::Right);
                time.setFrame(objc2_foundation::NSRect::new(
                    objc2_foundation::NSPoint::new(
                        width - 12.0 - 58.0,
                        (ROW_HEIGHT - 14.0) / 2.0,
                    ),
                    objc2_foundation::NSSize::new(58.0, 14.0),
                ));
                row.addSubview(&time);
            }

            view.addSubview(&row);
        }
    }

    // Size LAST, and PUSH it onto the popover explicitly: the popover does
    // NOT follow a preferredContentSize change made while it is shown
    // (HITL 2026-12-19: the window stayed at the placeholder height and
    // clipped the list to one row — the row above poked out as a sliver).
    // setContentSize resizes the presented popover live; preferredContentSize
    // stays in agreement for the first presentation.
    let size = objc2_foundation::NSSize::new(width, height);
    view.setFrameSize(size);
    content.setPreferredContentSize(size);
    popover.setContentSize(size);
}
