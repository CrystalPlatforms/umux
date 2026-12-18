// registry — the daemon-side session registry (#84, v1.7.0 phase 2).
//
// Storestation OWNS its sessions' shells (PRD story 105): each
// `sessions.create` spawns a real PTY through the shared session engine
// (session_core::pty_service — the same code the desktop app links
// in-process) and records it under its client-generated id. The record
// carries everything `sessions list` and the phase-4 rebind need: ids,
// title, cwd, shell, size, createdAt, attached clients.
//
// Output path: one pump thread per session owns the PTY's byte channel,
// appends every chunk into the session's bounded scrollback ring (capture
// from birth; replay is phase 5) and fans the bytes out to the session's
// subscribers as socket data frames. The pump also notices title
// announcements and the stream's end, turning both into control events for
// the subscribers:
//   {"event":"session.title","session":<client id>,"title":<text>}
//   {"event":"session.exit","session":<client id>,"exitCode":<code|null>}
// (Events are control frames WITHOUT an `id` — they are not responses to
// any request. That is the v1 event envelope; the protocol doc's op catalog
// names the lifecycle events, this is their wire shape.)
//
// Byte policy: the daemon streams raw bytes untouched. The ring stores
// verbatim copies; the title scanner only READS a copy — nothing in this
// path ever rewrites a byte.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde_json::{json, Value};

use session_core::escape_boundary;
use session_core::pty_service::{PtyHandle, PtyService};
use session_core::queries;
use session_core::{ring, title};

use crate::protocol::{codes, ErrorObj};

/// One message on a connection's outbound queue — the connection's writer
/// thread drains it onto the socket, so request responses and pushed
/// session frames share one serialized write path.
pub enum Outbound {
    Control(Value),
    Data { session: String, bytes: Vec<u8> },
}

/// The per-session state the pump thread shares with the registry without
/// touching the registry lock: the scrollback ring and the live subscriber
/// list for one session.
struct SessionShared {
    ring: Mutex<ring::RingBuffer>,
    /// Subscribers as (token, outbound queue). The token is the client's
    /// `subscriber` param from `session.subscribe` — one connection can
    /// attach and detach the same session repeatedly (panel remounts), and
    /// `session.unsubscribe` removes exactly its own attachment.
    subscribers: Mutex<Vec<(String, Sender<Outbound>)>>,
    /// Exactly one `session.exit` per session: an explicit kill and the
    /// pump's end-of-stream can race (the kill CAUSES the pump's wake-up);
    /// the first announcer wins.
    exit_announced: std::sync::atomic::AtomicBool,
}

impl SessionShared {
    fn new() -> Arc<SessionShared> {
        Arc::new(SessionShared {
            ring: Mutex::new(ring::RingBuffer::default()),
            subscribers: Mutex::new(Vec::new()),
            exit_announced: std::sync::atomic::AtomicBool::new(false),
        })
    }

    /// Fan one message out to every subscriber; a subscriber whose
    /// connection died (send fails) is dropped from the list. Each
    /// subscriber gets its own copy — `Outbound` is not `Clone` (it can
    /// carry large byte buffers), so this rebuilds per delivery.
    fn fan_out(&self, mut build: impl FnMut() -> Outbound) {
        let mut subs = self.subscribers.lock().expect("subscribers lock");
        subs.retain(|(_, sub)| sub.send(build()).is_ok());
    }

    /// Announce `session.exit` — `true` if THIS caller won the right, so
    /// the session's exit event is delivered exactly once.
    fn announce_exit(&self, event: Value) -> bool {
        use std::sync::atomic::Ordering;
        if self.exit_announced.swap(true, Ordering::SeqCst) {
            return false;
        }
        self.fan_out(|| Outbound::Control(event.clone()));
        true
    }
}

struct SessionRecord {
    /// The CLIENT-generated id — the protocol's session identity, the key
    /// in the map, and what every event frame carries. The PTY handle's
    /// numeric id is internal plumbing only.
    id: String,
    handle: PtyHandle,
    shell: String,
    cwd: PathBuf,
    cols: u16,
    rows: u16,
    workspace_id: Option<String>,
    tab_id: Option<String>,
    panel_id: Option<String>,
    created_at: u64,
    title: String,
    shared: Arc<SessionShared>,
}

/// The registry: the daemon's whole live-session state. Owned behind one
/// `Arc<Mutex<_>>` in the serve state — ops lock it briefly and never
/// block inside; the pump threads work on their own shared state.
///
/// Phase 6 (#88): the registry also maintains the crash-recovery pids file
/// (`storestation.pids`, one owned-shell pid per line). It is rewritten on
/// EVERY session-set change under the registry lock, so after a daemon
/// crash the file names exactly the shells that were alive at that moment —
/// the next start sweeps them (`server::sweep_stale_shells`). A clean stop
/// ends with zero sessions and the file removed.
pub struct Registry {
    /// The session engine, behind its OWN mutex — not the registry's: the
    /// fork/exec a `sessions.create` performs can take hundreds of
    /// milliseconds (longer under a login storm), and while it ran under
    /// the ONE registry lock every other daemon op stalled behind it
    /// (#141, the cold-start open storm: the rest of the boot wave's
    /// sessions.list/create/subscribe, every status poll, every write
    /// target). The engine mutex still serializes spawns among themselves;
    /// everything else answers meanwhile.
    pty: Arc<Mutex<PtyService>>,
    sessions: HashMap<String, SessionRecord>,
    /// Session ids whose spawn is currently in flight — create releases
    /// the registry lock for the fork/exec, and this reservation keeps the
    /// protocol's idempotency promise: a same-id create racing ours joins
    /// its result instead of double-spawning.
    spawning: HashMap<String, ()>,
    pids_path: Option<PathBuf>,
}

/// Everything `sessions.create` accepts (protocol params). `id` is REQUIRED
/// and client-generated; everything else has the daemon fallback a bare
/// CLI-created session would get (the desktop driver always sends the
/// resolved shell and cwd).
pub struct CreateParams {
    pub id: String,
    pub shell: Option<String>,
    pub cwd: Option<PathBuf>,
    pub cols: u16,
    pub rows: u16,
    pub title: Option<String>,
    pub workspace_id: Option<String>,
    pub tab_id: Option<String>,
    pub panel_id: Option<String>,
}

fn bad_params(message: impl Into<String>) -> ErrorObj {
    ErrorObj::new(codes::BAD_PARAMS, message, vec![])
}

fn session_not_found(id: &str) -> ErrorObj {
    ErrorObj::new(
        codes::SESSION_NOT_FOUND,
        format!("no session with id \"{id}\""),
        vec!["list live sessions: umux sessions list --json".into()],
    )
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The largest byte payload ONE replay data frame may carry for a session
/// whose id is `session_len` bytes: the wire caps every frame at 64 KiB
/// (protocol), and the frame's body spends 1 tag byte + 2 length bytes +
/// the session id before any replay bytes. A saturating floor of 1 keeps a
/// pathological (absurdly long) session id from underflowing.
fn replay_chunk_len(session_len: usize) -> usize {
    crate::protocol::MAX_FRAME_BYTES
        .saturating_sub(3 + session_len)
        .max(1)
}

/// The replay budget per subscribe: only the NEWEST 128 KiB of the ring go
/// out. Beyond xterm's scrollback (1000 lines) no client can display more,
/// and the full ring delivered as one instant burst overloaded WebKit's DOM
/// renderer — panels came up black with the text sitting in the DOM (the
/// #75 failure signature; macOS HITL 2026-09-21). 128 KiB ≈ 2–3 wire frames,
/// the scale the renderer demonstrably survives.
const REPLAY_BUDGET: usize = 128 * 1024;

fn exit_event(id: &str, exit_code: Option<i32>) -> Value {
    json!({
        "event": "session.exit",
        "session": id,
        "exitCode": exit_code,
    })
}

impl Registry {
    /// `pids_path` = where the crash-recovery file lives for this instance
    /// (`socketpath::session_pids_path` of the config dir). `None` keeps an
    /// instance from touching the filesystem at all (unit tests).
    pub fn new(pids_path: Option<PathBuf>) -> Self {
        Registry {
            pty: Arc::new(Mutex::new(PtyService::new())),
            sessions: HashMap::new(),
            spawning: HashMap::new(),
            pids_path,
        }
    }

    /// Rewrite the crash-recovery file to exactly the live shells' pids —
    /// or remove it when none are. Called on every session-set change while
    /// the registry lock is held; I/O failures are swallowed (the file is a
    /// best-effort hardening aid, never a session path).
    fn refresh_pids_file(&self) {
        let Some(path) = &self.pids_path else { return };
        let mut body = String::new();
        // One brief engine-lock acquisition for the whole pass — a spawn in
        // flight holds the engine mutex only for its fork/exec; waiting
        // here is bounded by that, never by the registry lock.
        let pty = self.pty.lock().expect("daemon pty lock");
        for record in self.sessions.values() {
            if let Some(pid) = pty.child_pid(&record.handle) {
                body.push_str(&pid.to_string());
                body.push('\n');
            }
        }
        if body.is_empty() {
            let _ = std::fs::remove_file(path);
        } else {
            let _ = std::fs::write(path, body);
        }
    }

    /// Spawn the session's shell and start its pump. Called THROUGH the
    /// shared Arc (`Registry::create(&arc, params)`) so the pump can reach
    /// the registry back for its end-of-stream bookkeeping. Idempotent by
    /// id (the protocol's create-by-key groundwork): an EXISTING id returns
    /// that session's summary and spawns nothing.
    ///
    /// The spawn runs OUTSIDE the registry lock (#141, the cold-start open
    /// storm): the fork/exec can take hundreds of milliseconds, and while
    /// it held the ONE global lock, every other daemon op stalled behind it
    /// — the rest of the boot wave's sessions.list/create/subscribe, every
    /// status poll, every write target. The flow:
    ///   1. lock briefly — idempotency check + id reservation (`spawning`);
    ///   2. fork/exec holding only the ENGINE's own mutex (spawns serialize
    ///      among themselves; nothing else does);
    ///   3. lock again — insert the record, start the pump.
    ///
    /// A same-id create arriving mid-spawn joins the reservation and waits
    /// for the record (or, on the spawner's failure, takes over the id).
    pub fn create(registry: &Arc<Mutex<Registry>>, params: CreateParams) -> Result<Value, ErrorObj> {
        if params.id.trim().is_empty() {
            return Err(bad_params(
                "sessions.create needs a non-empty \"id\" (client-generated UUIDv4)",
            ));
        }
        let shell = match params.shell {
            Some(shell) if !shell.trim().is_empty() => shell,
            // The same last-resort the app's chain ends at.
            _ => default_daemon_shell(),
        };
        let cwd = params
            .cwd
            .filter(|p| p.is_dir())
            .unwrap_or_else(home_dir_fallback);
        let id = params.id.clone();

        // Reserve-or-join: exactly one concurrent same-id create spawns.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        loop {
            let fresh_reservation = {
                let mut this = registry.lock().expect("registry lock");
                if let Some(existing) = this.summary(&id) {
                    return Ok(existing); // idempotent retry — never a double spawn
                }
                this.spawning.insert(id.clone(), ()).is_none()
            };
            if fresh_reservation {
                break;
            }
            // Another create is spawning THIS id right now — wait for it to
            // land (a fork/exec is sub-second; the deadline only catches a
            // wedged spawner).
            if std::time::Instant::now() >= deadline {
                return Err(bad_params(
                    "another create for this session id is still spawning its shell",
                ));
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }

        // THE SPAWN — the registry lock is NOT held. The engine mutex is the
        // only thing serializing this against other spawns.
        let pty = Arc::clone(&registry.lock().expect("registry lock").pty);
        let spawned = pty
            .lock()
            .expect("daemon pty lock")
            .open(&shell, cwd.clone(), params.cols, params.rows);

        let mut this = registry.lock().expect("registry lock");
        this.spawning.remove(&id);
        let (handle, rx) = spawned.map_err(|e| {
            ErrorObj::new(
                codes::IO_ERROR,
                format!("could not spawn the session shell: {e}"),
                vec![],
            )
        })?;
        let shared = SessionShared::new();
        let record = SessionRecord {
            id: id.clone(),
            handle,
            shell: shell.clone(),
            cwd: cwd.clone(),
            cols: params.cols,
            rows: params.rows,
            workspace_id: params.workspace_id.clone(),
            tab_id: params.tab_id.clone(),
            panel_id: params.panel_id.clone(),
            created_at: now_unix(),
            title: params.title.clone().unwrap_or_else(|| shell.clone()),
            shared: Arc::clone(&shared),
        };
        this.sessions.insert(id.clone(), record);

        // The pump: ring capture from birth + subscriber fan-out + title
        // events + the exit event when the byte channel closes.
        std::thread::spawn({
            let session_id = id.clone();
            let registry = Arc::clone(registry);
            move || pump_session(session_id, rx, shared, registry)
        });

        // The crash-recovery file now names this shell too (#88).
        this.refresh_pids_file();

        Ok(this.summary(&id).expect("just inserted"))
    }

    /// The pump's end-of-stream callback: reap the child, drop the record,
    /// return the exit code for the exit event.
    fn session_finished(&mut self, id: &str) -> Option<i32> {
        let record = self.sessions.remove(id)?;
        let code = self
            .pty
            .lock()
            .expect("daemon pty lock")
            .kill_and_reap(&record.handle);
        self.refresh_pids_file();
        code
    }

    /// Resolve one session's write target: the decoded bytes and a CLONEABLE
    /// writer for its master. The caller writes OUTSIDE the registry lock
    /// (#122) — a master write blocks while the session's input queue is
    /// full (a raw-mode program that stopped reading), and that block must
    /// stall only this session's keystrokes, never the other sessions' ops
    /// (the same class as the 2026-10-20 cwd freeze). Params: `id` + base64
    /// `data`; validation errors here, I/O errors on the caller's write.
    pub fn write_target(
        &self,
        id: &str,
        data_b64: &str,
    ) -> Result<(session_core::pty_service::PtyWriter, Vec<u8>), ErrorObj> {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data_b64)
            .map_err(|_| bad_params("\"data\" is not valid base64"))?;
        let handle = self
            .sessions
            .get(id)
            .ok_or_else(|| session_not_found(id))?
            .handle;
        let writer = self
            .pty
            .lock()
            .expect("daemon pty lock")
            .writer_for(&handle)
            .map_err(|e| ErrorObj::new(codes::IO_ERROR, format!("write failed: {e}"), vec![]))?;
        Ok((writer, bytes))
    }

    pub fn resize(&mut self, id: &str, cols: u16, rows: u16) -> Result<(), ErrorObj> {
        let handle = self
            .sessions
            .get(id)
            .ok_or_else(|| session_not_found(id))?
            .handle;
        self.pty
            .lock()
            .expect("daemon pty lock")
            .resize(&handle, cols, rows)
            .map_err(|e| ErrorObj::new(codes::IO_ERROR, format!("resize failed: {e}"), vec![]))
    }

    /// Attach one connection to the session's push stream. `subscriber` is
    /// the client's attachment token — the same value later handed to
    /// [`Registry::unsubscribe`] removes exactly this attachment (a panel
    /// remount must not leave a phantom subscriber behind).
    ///
    /// Phase 5 replay (#87): before the new attachment can receive any LIVE
    /// frame, it first receives the session's whole captured scrollback as
    /// data frames — strict replay→live ordering, no gap, no duplication.
    /// The ring and subscriber locks are taken TOGETHER for snapshot+register:
    /// the pump releases the ring lock before it ever takes the subscriber
    /// lock, so nothing else can hold both, and holding both here closes the
    /// race where a live frame would land between the snapshot and the
    /// registration (it would reach nobody — the gap phase 5 exists to kill).
    pub fn subscribe(
        &mut self,
        id: &str,
        subscriber: &str,
        outbound: Sender<Outbound>,
    ) -> Result<Value, ErrorObj> {
        let shared = Arc::clone(
            &self
                .sessions
                .get(id)
                .ok_or_else(|| session_not_found(id))?
                .shared,
        );
        let ring = shared.ring.lock().expect("ring lock");
        let mut subs = shared.subscribers.lock().expect("subscribers lock");
        // The recorded prefix first — chunked under the frame cap, oldest
        // bytes first, exactly as they were captured (verbatim; the byte
        // policy forbids rewriting anything). Only the newest REPLAY_BUDGET
        // bytes go out — the oldest tail beyond xterm's scrollback is
        // undisplayable and the full-ring burst blacks WebKit's renderer
        // (the #75 failure signature; macOS HITL 2026-09-21). The window's
        // START is realigned to the next escape-sequence boundary
        // (escape_boundary, #115): a budget cut landing inside a sequence
        // (e.g. the echoed DA1 answer `\x1b[?1;2c`) would replay the
        // sequence's headless tail — `1;2c1;2c…` rendered as literal text
        // on every reattach, the macOS restart garbage.
        //
        // Alignment alone was not enough (#120, macOS 2026-10-23): an INTACT
        // interrogation sequence replays fine and a fresh xterm ANSWERS it
        // into the session's input — a shell at a prompt echoes the answer
        // as visible `1;2c` text, one more run per reattach. The replay is
        // a reconstruction, so the queries drop whole (queries module);
        // the LIVE stream — ring capture and subscriber fan-out below —
        // stays byte-identical, where the byte policy actually lives.
        let snapshot = ring.snapshot();
        let aligned = escape_boundary::replay_slice(&snapshot, REPLAY_BUDGET);
        let replay = queries::strip_device_queries(aligned);
        for chunk in replay.chunks(replay_chunk_len(id.len())) {
            let _ = outbound.send(Outbound::Data {
                session: id.to_string(),
                bytes: chunk.to_vec(),
            });
        }
        subs.push((subscriber.to_string(), outbound));
        Ok(json!({ "subscribed": true, "attachedClients": subs.len() }))
    }

    /// Detach one attachment (by its `subscriber` token) without touching
    /// the session itself — the panel closed; the session lives on.
    pub fn unsubscribe(&mut self, id: &str, subscriber: &str) -> Result<Value, ErrorObj> {
        let shared = Arc::clone(
            &self
                .sessions
                .get(id)
                .ok_or_else(|| session_not_found(id))?
                .shared,
        );
        let mut subs = shared.subscribers.lock().expect("subscribers lock");
        subs.retain(|(token, _)| token != subscriber);
        Ok(json!({ "unsubscribed": true, "attachedClients": subs.len() }))
    }

    /// The per-session lookups the desktop driver needs (the app asks these
    /// per panel all the time: close confirmations, agent-status presence,
    /// the cwd snapshot, the ports-tooltip roots). One op carries them all.
    /// Sessions that already exited answer `sessionNotFound` (the record is
    /// dropped at exit) — the driver learns of an exit by its output
    /// channel closing, exactly like an in-process panel.
    pub fn status(&mut self, id: &str) -> Result<Value, ErrorObj> {
        let record = self
            .sessions
            .get(id)
            .ok_or_else(|| session_not_found(id))?;
        let handle = record.handle;
        // One brief engine-lock acquisition for all four lookups (they are
        // fast in-memory reads; a spawn in flight delays this only for its
        // own fork/exec — never for the registry lock, #141).
        let mut pty = self.pty.lock().expect("daemon pty lock");
        let busy = pty.is_busy(&handle);
        let child_pid = pty.child_pid(&handle);
        let foreground_pid = pty.foreground_pid(&handle);
        let exit_code = pty.child_exit_code(&handle).ok().flatten();
        // The RECORDED spawn directory, never a live read: `process_cwd`
        // shells out to `lsof` on macOS, and it used to run HERE — under
        // the registry lock the dispatcher holds — so every `session.write`
        // (each keystroke) stalled behind the status poll's lsof chain:
        // terminals froze while the UI stayed alive (2026-10-20 reports,
        // macOS + Windows). The app resolves the LIVE cwd itself from
        // `childPid` (session_driver::pty_cwd, on its blocking pool) — on
        // Windows this recorded value was already what status reported
        // (no /proc equivalent; the #81 fallback), so all platforms now
        // behave the same. Everything above stays a fast in-memory read.
        let cwd = record.cwd.display().to_string();
        Ok(json!({
            "busy": busy,
            "childPid": child_pid,
            "foregroundPid": foreground_pid,
            "cwd": cwd,
            "exitCode": exit_code,
        }))
    }

    /// Kill one session: stop the child, wait for it, notify the
    /// subscribers (story 110 semantics — a killed session is dead for
    /// everyone attached) and drop the record.
    pub fn kill(&mut self, id: &str) -> Result<Value, ErrorObj> {
        let record = self
            .sessions
            .remove(id)
            .ok_or_else(|| session_not_found(id))?;
        let exit_code = self
            .pty
            .lock()
            .expect("daemon pty lock")
            .kill_and_reap(&record.handle);
        self.refresh_pids_file();
        let event = exit_event(&record.id, exit_code);
        record.shared.announce_exit(event);
        Ok(json!({ "killed": true, "id": record.id }))
    }

    /// The clean-stop contract (story 110): kill EVERY owned shell and wait
    /// for each, so `umux-storestation stop` (or Ctrl+C, or the shutdown
    /// op) leaves zero descendant processes. OS-level binding of child
    /// lifetime to the daemon — job object kill-on-close on Windows,
    /// process groups on Unix — is phase 6's crash-hardening half; this is
    /// the explicit clean path.
    pub fn kill_all(&mut self) {
        let ids: Vec<String> = self.sessions.keys().cloned().collect();
        for id in ids {
            if let Err(err) = self.kill(&id) {
                eprintln!("umux-storestation: stop: could not kill session {id}: {err:?}");
            }
        }
    }

    pub fn len(&self) -> usize {
        self.sessions.len()
    }

    pub fn is_empty(&self) -> bool {
        self.sessions.is_empty()
    }

    /// (sessions, total attached clients) — the `storestation.status` pair.
    pub fn counts(&self) -> (usize, usize) {
        let attached = self
            .sessions
            .values()
            .map(|r| {
                r.shared
                    .subscribers
                    .lock()
                    .map(|s| s.len())
                    .unwrap_or(0)
            })
            .sum();
        (self.sessions.len(), attached)
    }

    /// `sessions.list` (protocol: default limit 100, max 1000, `truncated`
    /// beyond). Oldest first by createdAt, so a truncated list keeps the
    /// longest-lived sessions visible.
    pub fn list(&self, limit: usize) -> Value {
        let mut ordered: Vec<&SessionRecord> = self.sessions.values().collect();
        ordered.sort_by_key(|r| r.created_at);
        let truncated = ordered.len() > limit;
        let sessions: Vec<Value> = ordered
            .into_iter()
            .take(limit)
            .map(|r| Self::record_json(r))
            .collect();
        json!({ "sessions": sessions, "truncated": truncated })
    }

    /// One session's summary object — the `sessions.list` entry shape AND
    /// the `sessions.create` result.
    pub fn summary(&self, id: &str) -> Option<Value> {
        self.sessions.get(id).map(Self::record_json)
    }

    fn record_json(r: &SessionRecord) -> Value {
        let attached = r
            .shared
            .subscribers
            .lock()
            .map(|s| s.len())
            .unwrap_or(0);
        json!({
            "id": r.id,
            "title": r.title,
            "workspaceId": r.workspace_id,
            "tabId": r.tab_id,
            "panelId": r.panel_id,
            "cwd": r.cwd.display().to_string(),
            "shell": r.shell,
            "cols": r.cols,
            "rows": r.rows,
            "attachedClients": attached,
            // Unix epoch seconds — the protocol sketch's "…" placeholder
            // pinned no format; the wire value is a number.
            "createdAt": r.created_at,
        })
    }
}

impl Default for Registry {
    fn default() -> Self {
        Registry::new(None)
    }
}

/// The pump loop for one session: ring capture, subscriber fan-out, title
/// events, and the terminal exit event. Runs until the PTY's byte channel
/// closes (child exit or kill), then removes the record from the registry
/// and announces `session.exit` to whoever is still attached.
fn pump_session(
    session_id: String,
    rx: mpsc::Receiver<Vec<u8>>,
    shared: Arc<SessionShared>,
    registry: Arc<Mutex<Registry>>,
) {
    let mut last_title: Option<String> = None;
    while let Ok(chunk) = rx.recv() {
        {
            let mut ring = shared.ring.lock().expect("ring lock");
            ring.push(&chunk);
        }
        // Title announcements ride the stream (OSC 0/2). Read-only scan —
        // the chunk itself goes out verbatim below.
        if let Some(text) = title::scan_title(&chunk) {
            if last_title.as_deref() != Some(text.as_str()) {
                last_title = Some(text.clone());
                let event = json!({
                    "event": "session.title",
                    "session": session_id,
                    "title": text,
                });
                shared.fan_out(|| Outbound::Control(event.clone()));
            }
        }
        shared.fan_out(|| Outbound::Data {
            session: session_id.clone(),
            bytes: chunk.clone(),
        });
    }

    // Output ended: reap through the registry (it owns the child), then
    // tell the subscribers — once (a concurrent kill races us for it).
    let exit_code = registry
        .lock()
        .expect("registry lock")
        .session_finished(&session_id);
    let event = exit_event(&session_id, exit_code);
    shared.announce_exit(event);
}

/// The daemon's last-resort shell when a create arrives without one.
fn default_daemon_shell() -> String {
    if cfg!(windows) {
        "powershell.exe".to_string()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
    }
}

fn home_dir_fallback() -> PathBuf {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    match std::env::var_os(var) {
        Some(dir) => PathBuf::from(dir),
        None => std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")),
    }
}

#[cfg(test)]
mod cold_start_open_storm_tests {
    use super::*;

    // Issue #141 (the cold-start open storm): a create waiting for its spawn
    // (here: the test holds the ENGINE's mutex to simulate the slow fork/exec
    // of a login storm) must stall NOTHING else. Before the fix the spawn ran
    // under the ONE registry lock, so the rest of the boot wave's
    // sessions.list / status / subscribe — and with it every panel behind
    // them — waited for someone else's fork/exec. The test only compiles
    // against the post-fix shape (the engine behind its own Arc<Mutex<_>>):
    // holding it from the test is exactly what a concurrent spawn does.
    //
    // Assumptions (stated before RED): create_params() builds a minimal
    // params set; the shell /bin/sh spawns a real PTY (same engine the
    // sessions_live integration tests drive); "list answers meanwhile" is
    // bounded by list (a registry map read), not by the spawn.
    fn create_params(id: &str) -> CreateParams {
        CreateParams {
            id: id.to_string(),
            shell: Some("/bin/sh".to_string()),
            cwd: None,
            cols: 80,
            rows: 24,
            title: None,
            workspace_id: None,
            tab_id: None,
            panel_id: None,
        }
    }

    // Gate: `#[cfg(not(windows))]` (v2.1.0 TESTY — surfaced by the Windows
    // run) — both tests spawn a REAL PTY from the hard-coded /bin/sh premise;
    // on Windows CreateProcessW refuses it and the create answers ioError.
    // The same rule as the sh-only tests in core.rs/protocol.rs and the
    // write_backpressure/reattach gates; the core:: filter CI runs never
    // executed them on Windows.
    #[test]
    #[cfg(not(windows))]
    fn create_waiting_on_its_spawn_does_not_block_other_ops() {
        let registry = Arc::new(Mutex::new(Registry::new(None)));
        // A spawn "in progress": the engine mutex is held by someone else.
        let engine = Arc::clone(&registry.lock().expect("registry lock").pty);
        let gate = engine.lock().expect("engine lock");

        let worker = {
            let registry = Arc::clone(&registry);
            std::thread::spawn(move || Registry::create(&registry, create_params("in-flight")))
        };

        // While the create is stuck on the engine, the registry must answer.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut listed = false;
        while std::time::Instant::now() < deadline {
            {
                let this = registry.lock().expect("registry lock");
                if this.spawning.contains_key("in-flight") {
                    // The create reached its reservation — it is now waiting
                    // for the engine. list() (the boot wave's rebind lookup)
                    // must answer under the same conditions.
                    let _ = this.list(100);
                    listed = true;
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(
            listed,
            "the create never reached its reservation — the test did not exercise the wait"
        );

        // Release the engine; the create completes.
        drop(gate);
        let summary = worker
            .join()
            .expect("create thread")
            .expect("create after the gate opens");
        assert_eq!(summary["id"], "in-flight");
        {
            let mut this = registry.lock().expect("registry lock");
            assert_eq!(this.len(), 1);
            // The reservation is settled either way.
            assert!(this.spawning.is_empty());
            this.kill("in-flight").expect("clean up the spawned shell");
        }
    }

    // The reservation keeps the protocol's idempotency contract across the
    // now- unlocked spawn window: two concurrent creates with the SAME id
    // must yield exactly one session (never a double spawn).
    #[test]
    #[cfg(not(windows))]
    fn concurrent_same_id_creates_spawn_exactly_one_session() {
        let registry = Arc::new(Mutex::new(Registry::new(None)));
        let mut handles = Vec::new();
        for _ in 0..4 {
            let registry = Arc::clone(&registry);
            handles.push(std::thread::spawn(move || {
                Registry::create(&registry, create_params("same-id"))
            }));
        }
        for handle in handles {
            handle.join().expect("create thread").expect("create");
        }
        let mut this = registry.lock().expect("registry lock");
        assert_eq!(
            this.len(),
            1,
            "four same-id creates must produce exactly one session"
        );
        assert!(this.spawning.is_empty(), "no reservation may leak");
        this.kill("same-id").expect("clean up the spawned shell");
    }
}
