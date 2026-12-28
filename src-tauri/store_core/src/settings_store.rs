// SettingsStore — persists the feature toggles (v0.2 Phase 3 / #27).
//
// Deep module split mirroring workspace_store:
//   - parse_settings / serialize_settings: pure, no I/O — trivially
//     unit-testable. parse_settings MUST return defaults rather than panic on
//     a corrupted file (same corruption fallback as workspaces, PRD story 38).
//   - SettingsStore::load / save: thin wrapper over a config path. A missing
//     file is normal on first run -> defaults.
//
// The serialized shape is shared with the TS frontend
// ({ notificationsEnabled, agentStatusEnabled, sessionRestoreEnabled,
// portsTooltipEnabled }), so Rust and JS agree byte-for-byte. Defaults:
// notifications on, agent status on, session restore on, ports tooltip on.
// Analytics is ALWAYS ON with no flag anywhere (quickupdate 2026-09-12,
// Adam): the old analyticsEnabled kill switch is gone from the schema — a
// stale key in an old settings.json parses as an unknown field and is
// ignored.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::workspace_store::ConfigStatus;

/// Serde default for toggles that default to ON (so a `{}` or partially
/// written file loads them enabled, matching `Settings::default()`).
fn default_true() -> bool {
    true
}

/// v2.0.0 (#146): the Agents View placements the enum whitelist accepts. The
/// setting is a plain string on the wire (camelCase `agentsViewPlacement`);
/// anything outside this list coerces back to `"off"` — a hand-edited or
/// forward-written file must never put junk on the UI's match arms.
pub const AGENTS_VIEW_PLACEMENTS: [&str; 3] = ["off", "docked", "separate"];

/// v2.0.0 (plan decision 5): the Livebar's 9-segment pool — the config's
/// `segments` list filters to these names, order preserved, deduped.
pub const LIVEBAR_SEGMENTS: [&str; 9] = [
    "agent-status",
    "workspace",
    "folder",
    "tab",
    "agent-type",
    "git-branch",
    "worktree",
    "time-running",
    "unread",
];

/// v2.0.0 (plan decision 5): the default Livebar row — Agent Status |
/// Workspace | Folder.
pub const DEFAULT_LIVEBAR_SEGMENTS: [&str; 3] = ["agent-status", "workspace", "folder"];

/// The `switcherLabels` defaults (#130): every tab label is renameable; these
/// three are what a fresh install shows.
pub const DEFAULT_SWITCHER_LABEL_LOCAL: &str = "Local";
pub const DEFAULT_SWITCHER_LABEL_AGENTS: &str = "Agents";
pub const DEFAULT_SWITCHER_LABEL_SSH: &str = "SSH";

fn default_agents_view_placement() -> String {
    "off".into()
}

fn default_switcher_label_local() -> String {
    DEFAULT_SWITCHER_LABEL_LOCAL.into()
}

fn default_switcher_label_agents() -> String {
    DEFAULT_SWITCHER_LABEL_AGENTS.into()
}

fn default_switcher_label_ssh() -> String {
    DEFAULT_SWITCHER_LABEL_SSH.into()
}

fn default_livebar_segments() -> Vec<String> {
    DEFAULT_LIVEBAR_SEGMENTS.iter().map(|s| (*s).into()).collect()
}

// --- shape coercion for the v2.0.0 fields (#146) -------------------------------
//
// The TS mirror's coerceSettings owns the same rules (src/settings.ts); both
// sides must answer a junk payload identically, because a hand-edited
// settings.json loads through THIS side too (the CLI's offline path) and
// through coerceSettings (the app's boot path). Junk coerces, never fails:
// one bad field failing the WHOLE parse would reset every setting
// (the sidebarWidth lesson, pinned in the tests below).

/// Enum whitelist: a known placement survives, everything else is `"off"`.
fn coerce_placement_value(raw: &Value) -> String {
    match raw.as_str() {
        Some(s) if AGENTS_VIEW_PLACEMENTS.contains(&s) => s.into(),
        _ => "off".into(),
    }
}

/// A switcher label survives only as a non-blank string; anything else falls
/// back to that label's default (per-label, so one blank field never wipes
/// the other two).
fn coerce_label_value(raw: &Value, default: &str) -> String {
    match raw.as_str() {
        Some(s) if !s.trim().is_empty() => s.into(),
        _ => default.into(),
    }
}

/// The Livebar segment config: a list is filtered to the known 9 with first
/// occurrence order kept and duplicates dropped; an empty result (all junk,
/// or an explicit `[]` — the header-less row needs at least one segment) and
/// any non-array fall back to the default three.
fn coerce_segments_value(raw: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(list) = raw.as_array() {
        for item in list {
            let Some(s) = item.as_str() else { continue };
            if !LIVEBAR_SEGMENTS.contains(&s) || out.iter().any(|known| known == s) {
                continue;
            }
            out.push(s.into());
        }
    }
    if out.is_empty() {
        default_livebar_segments()
    } else {
        out
    }
}

fn deserialize_placement<'de, D>(d: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(coerce_placement_value(&Value::deserialize(d)?))
}

fn deserialize_switcher_label(
    raw: Value,
    default: &str,
) -> String {
    coerce_label_value(&raw, default)
}

macro_rules! label_deserializer {
    ($name:ident, $default:expr) => {
        fn $name<'de, D>(d: D) -> Result<String, D::Error>
        where
            D: serde::Deserializer<'de>,
        {
            Ok(deserialize_switcher_label(Value::deserialize(d)?, $default))
        }
    };
}

label_deserializer!(deserialize_label_local, DEFAULT_SWITCHER_LABEL_LOCAL);
label_deserializer!(deserialize_label_agents, DEFAULT_SWITCHER_LABEL_AGENTS);
label_deserializer!(deserialize_label_ssh, DEFAULT_SWITCHER_LABEL_SSH);

fn deserialize_livebar_segments<'de, D>(d: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(coerce_segments_value(&Value::deserialize(d)?))
}

// --- accent (v2.1.0, #139) -----------------------------------------------------
//
// The accent value model (plan decision 8): `None` (the default blue) or a
// STRICT lowercase `#rrggbb`. SET is strict (the CLI's `settings set accent`
// refuses junk naming the two valid shapes; the UI's native color picker
// only emits lowercase hex) — LOAD is junk-tolerant like every other field:
// anything that is not a strict hex coerces to `None`, so a hand-edited
// settings.json can never poison the field (and a forward-written or
// uppercase file falls back to the default blue, not to a broken accent).

/// The strict lowercase `#rrggbb` test — the ONLY accepted `accent` value
/// shape, on both the load and the set path.
pub fn is_strict_accent_hex(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7
        && bytes[0] == b'#'
        && bytes[1..]
            .iter()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// Junk-tolerant load: a non-string, a null, or anything that fails
/// [`is_strict_accent_hex`] coerces to `None` (the default). Read as a
/// generic `Value` first — deserializing straight into `Option<String>`
/// would ERROR on a non-string payload and fail the whole parse (the
/// sidebarWidth lesson: one junk field must never reset every setting).
/// Shared by BOTH strict-hex settings: `accent` (#139) and `bg` (#166) —
/// same value model, same tolerance, two independent fields.
fn deserialize_strict_hex_option<'de, D>(d: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(match Value::deserialize(d)? {
        Value::String(s) if is_strict_accent_hex(&s) => Some(s),
        _ => None,
    })
}

// --- shortcuts (v2.2.0, #172) ---------------------------------------------------
//
// The keyboard rebinding map: action id -> canonical chord, ONE settings
// field for the whole surface (plan decision 4). The action list and the
// DEFAULT bindings below mirror the frontend's ActionRegistry
// (`src/actionRegistry.ts` — issue F1 lands it; until then `src/shortcuts.ts`'s
// Command union + TABLE/ARROWS are the source of truth). SHARED CONTRACT, two
// languages: the id list, the default table and the chord grammar must stay
// identical on both sides — the parity tests pin them (the accent
// `is_strict_accent_hex` twin pattern).
//
// LOAD is junk-tolerant PER ENTRY (the segments/labels lesson at map scale):
// an unknown action id or a chord failing [`is_valid_chord`] is dropped
// alone — that action falls back to its default and the other entries
// survive. SET is strict (the CLI's `settings set shortcut-<id>` refuses
// junk naming the rule). Absent key / empty map = every action on its
// default, so every pre-v2.2.0 settings.json loads unchanged.
//
// The map is a BTreeMap (not a std HashMap): a std HashMap serializes in a
// randomized order, which would reshuffle settings.json's bytes on every
// save; BTreeMap keeps a same-settings file byte-stable (the round-trip
// byte-identity AC). The WIRE shape the plan fixes — a JSON object of
// id -> chord strings under the camelCase key `shortcuts` — is unchanged.

/// v2.2.0 (#172): every rebindable action id — the app command layer (plan
/// decision 2): the ten `Command`s of `src/shortcuts.ts` plus
/// `open-command-palette` (the v2.2.0 palette). (The plan's "12 actions"
/// counts `open-settings` twice — it is already one of the ten; the real
/// surface is these eleven.)
pub const SHORTCUT_ACTIONS: [&str; 11] = [
    "new-workspace",
    "new-tab",
    "next-workspace",
    "prev-workspace",
    "split-horizontal",
    "split-vertical",
    "close-panel",
    "toggle-zoom",
    "jump-to-unread",
    "open-command-palette",
    "open-settings",
];

/// v2.2.0 (#172): the default binding per action — exactly the chords
/// `src/shortcuts.ts` ships today (N/T/H/E/W/Z/U, the two arrows,
/// `Meta+,`) plus the palette's `Ctrl+Shift+P` (plan decision 3).
pub const DEFAULT_SHORTCUTS: [(&str, &str); 11] = [
    ("new-workspace", "Ctrl+Shift+N"),
    ("new-tab", "Ctrl+Shift+T"),
    ("next-workspace", "Ctrl+Shift+ArrowRight"),
    ("prev-workspace", "Ctrl+Shift+ArrowLeft"),
    ("split-horizontal", "Ctrl+Shift+H"),
    ("split-vertical", "Ctrl+Shift+E"),
    ("close-panel", "Ctrl+Shift+W"),
    ("toggle-zoom", "Ctrl+Shift+Z"),
    ("jump-to-unread", "Ctrl+Shift+U"),
    ("open-command-palette", "Ctrl+Shift+P"),
    ("open-settings", "Meta+,"),
];

/// The default chord of a known action id (`None` for an unknown id).
pub fn default_shortcut(action: &str) -> Option<&'static str> {
    DEFAULT_SHORTCUTS
        .iter()
        .find(|(id, _)| *id == action)
        .map(|(_, chord)| *chord)
}

/// v2.2.0 (#172): the ONLY chord shapes a `shortcuts` entry may hold — the
/// three rebinding families plus the settings slot, exact-case (strict SET,
/// junk-drops-on-LOAD; the accent uppercase precedent):
/// - `Ctrl+Shift+<letter>` — one ASCII letter, canonical uppercase
/// - `Ctrl+Shift+<digit>` — one ASCII digit
/// - `Ctrl+Shift+<ArrowKey>` — ArrowUp / ArrowDown / ArrowLeft / ArrowRight
/// - `Meta+,` — the open-settings macOS slot
/// Plain Ctrl+letter, bare keys and Alt/Meta+letter chords are exactly what
/// the shell keeps for the terminal — the AC3 rule this grammar encodes
/// ("rebinding changes the KEY, never the modifier family", plan decision 3).
pub fn is_valid_chord(chord: &str) -> bool {
    let parts: Vec<&str> = chord.split('+').collect();
    match parts.as_slice() {
        ["Ctrl", "Shift", key] => {
            let bytes = key.as_bytes();
            (bytes.len() == 1 && (bytes[0].is_ascii_uppercase() || bytes[0].is_ascii_digit()))
                || matches!(*key, "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight")
        }
        ["Meta", ","] => true,
        _ => false,
    }
}

/// v2.2.0 (#172): the action (if any) whose EFFECTIVE binding — saved
/// override, else its [`DEFAULT_SHORTCUTS`] entry — already equals `chord`,
/// excluding `exclude` itself. The Rust half of the editor's
/// `findBindingConflict` (plan decision 5: a conflict is a blocked save
/// naming the other action, never a last-write-wins).
pub fn find_shortcut_conflict(
    overrides: &BTreeMap<String, String>,
    chord: &str,
    exclude: &str,
) -> Option<&'static str> {
    SHORTCUT_ACTIONS.iter().copied().find(|&id| {
        id != exclude
            && overrides
                .get(id)
                .map(String::as_str)
                .or_else(|| default_shortcut(id))
                == Some(chord)
    })
}

/// Junk-tolerant LOAD, per entry: only known action ids whose chord passes
/// [`is_valid_chord`] survive; everything else (an unknown id, a malformed
/// or non-string chord) is dropped ALONE — the other entries and the rest
/// of the file always survive. Read as a generic `Value` first:
/// deserializing straight into the map would ERROR on a non-string value
/// and fail the whole parse (the sidebarWidth lesson).
pub fn coerce_shortcuts_value(raw: &Value) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(map) = raw.as_object() {
        for (id, value) in map {
            if !SHORTCUT_ACTIONS.contains(&id.as_str()) {
                continue;
            }
            if let Some(chord) = value.as_str() {
                if is_valid_chord(chord) {
                    out.insert(id.clone(), chord.to_string());
                }
            }
        }
    }
    out
}

fn deserialize_shortcuts<'de, D>(d: D) -> Result<BTreeMap<String, String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(coerce_shortcuts_value(&Value::deserialize(d)?))
}

#[derive(Serialize, Deserialize, PartialEq, Eq, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Master gate for desktop notifications. Seeds the app-wide mute flag at
    /// startup (v0.2 Phase 3 / #27 supersedes the session-only mute button:
    /// the bell button and this toggle are one persisted source of truth).
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    /// Hides/shows the per-panel agent status indicators (frontend-only gate;
    /// the status machines keep running either way so re-enabling is instant).
    #[serde(default = "default_true")]
    pub agent_status_enabled: bool,
    /// Session restore (v0.2 Phase 5 / #29 + HITL follow-up): snapshot each
    /// panel's cwd on close and reopen panels in those directories. Off =
    /// layouts and workspace definitions still round-trip (Phase 1
    /// persistence), but every shell starts in the default cwd — the v0.1
    /// behavior.
    #[serde(default = "default_true")]
    pub session_restore_enabled: bool,
    /// Master gate for the hover-pulled listening-ports tooltip (#43): tab
    /// rows and sidebar workspace rows. Frontend-only (the tab_ports backend
    /// is only ever called from the tooltip's hover handlers), so off = no
    /// query and no tooltip.
    #[serde(default = "default_true")]
    pub ports_tooltip_enabled: bool,
    /// What to launch when the user starts "umux": `"gui"` (the desktop app,
    /// today's only reality) or `"tui"` (the terminal UI, v1.7.0 / #60).
    /// Written today by `umux config set default-launch-mode`; nothing reads
    /// it until the TUI launcher lands, and a pre-#60 file loads as `"gui"`.
    #[serde(default = "default_launch_mode")]
    pub default_launch_mode: String,
    /// #80 (v1.6.0): shows the git-branch labels on tab rows. ON by default —
    /// off blanks them display-only (the frontend keeps resolving branches).
    #[serde(default = "default_true")]
    pub show_tab_branch: bool,
    /// #81 (v1.6.0): one folder line per tab (agent chip + folder) on each
    /// workspace row. Default off = rows render exactly as before.
    #[serde(default)]
    pub show_tab_folders: bool,
    /// #77 (v1.6.0): the default shell every newly opened LOCAL tab spawns
    /// through. `None` = "Auto" — the backend fallback chain (override →
    /// $SHELL → passwd → /bin/sh; hardcoded powershell.exe on Windows when
    /// nothing else) stays untouched, which is today's behavior. `Some(cmd)`
    /// is a shell path / custom command passed to pty_open verbatim. SSH
    /// tabs never read it; no schema migration (new field with a default).
    #[serde(default)]
    pub default_shell: Option<String>,
    /// Quickupdate 2026-09-12: the sidebar's dragged width in px, persisted
    /// so a resize survives restart. `None` = the CSS default; the shell
    /// clamps the applied value to its own min/max at render time (a width
    /// dragged in a larger window must not eat a smaller one). Backend-only
    /// round-trip — nothing in Rust reads the value; no schema migration
    /// (new field with a default).
    #[serde(default)]
    pub sidebar_width: Option<u32>,
    /// v1.7.0 (#86): the umux Storestation block. Additive — a pre-#86
    /// settings.json loads with the daemon OFF (exactly today's behavior),
    /// per the additive-fields rule.
    #[serde(default)]
    pub storestation: StorestationSettings,
    /// v2.0.0 (#146): the Agents View placement (#135) — `"off"` (default,
    /// the sidebar renders exactly as before) / `"docked"` (a split at the
    /// bottom of the Local view) / `"separate"` (a full switcher tab). Junk
    /// coerces back to `"off"` (enum whitelist).
    #[serde(
        default = "default_agents_view_placement",
        deserialize_with = "deserialize_placement"
    )]
    pub agents_view_placement: String,
    /// v2.0.0 (#146): the docked split's persisted height in px — the
    /// `sidebarWidth` precedent (Option<u32>: a fractional payload fails the
    /// whole parse, so the frontend rounds dragged heights to whole px).
    #[serde(default)]
    pub agents_view_split_height: Option<u32>,
    /// v2.0.0 (#146): the sidebar switcher's three renameable labels (#130).
    #[serde(default)]
    pub switcher_labels: SwitcherLabels,
    /// v2.0.0 (#146): the umux Livebar block. Default ON — the recorded PO
    /// exception to the off-by-default rule (plan decision 6). Additive: a
    /// pre-v2.0.0 settings.json loads with the tray on and the default row.
    #[serde(default)]
    pub livebar: LivebarSettings,
    /// v2.1.0 (#139): the global accent color — `None` = the default blue
    /// (the stylesheet's own rules stand), `Some(hex)` = a strict lowercase
    /// `#rrggbb` every accent surface follows. Junk on the wire coerces to
    /// `None` on LOAD (see [`is_strict_accent_hex`]); SET is strict.
    /// Additive: every pre-v2.1.0 file loads unchanged.
    #[serde(default, deserialize_with = "deserialize_strict_hex_option")]
    pub accent: Option<String>,
    /// v2.1.0 PO round 3 (#166): the Background setting — INDEPENDENT of
    /// `accent` (accent colors elements, bg tints the big surfaces). Same
    /// value model: `None` = today's dark look (the stylesheet's own
    /// surfaces), `Some(hex)` = a strict lowercase `#rrggbb` the surface
    /// family blends toward (the frontend's src/appBg.ts, the accent.ts
    /// pattern). Junk on the wire coerces to `None` on LOAD; SET is strict.
    /// Additive: every pre-#166 file loads unchanged.
    #[serde(default, deserialize_with = "deserialize_strict_hex_option")]
    pub bg: Option<String>,
    /// v2.2.0 (#172): the keyboard rebinding map — action id -> canonical
    /// chord ([`SHORTCUT_ACTIONS`] / [`DEFAULT_SHORTCUTS`] / [`is_valid_chord`]
    /// are the contract). Strict on SET, junk-tolerant per entry on LOAD
    /// ([`coerce_shortcuts_value`]); absent / empty = every action on its
    /// default. Additive: every pre-v2.2.0 file loads unchanged.
    #[serde(default, deserialize_with = "deserialize_shortcuts")]
    pub shortcuts: BTreeMap<String, String>,
}

/// The sidebar view switcher's labels (#130, v2.0.0): defaults "Local" /
/// "Agents" / "SSH", each renameable in place. A blank or non-string field
/// falls back to ITS default only — the other labels keep their saved names.
#[derive(Serialize, Deserialize, PartialEq, Eq, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SwitcherLabels {
    #[serde(
        default = "default_switcher_label_local",
        deserialize_with = "deserialize_label_local"
    )]
    pub local: String,
    #[serde(
        default = "default_switcher_label_agents",
        deserialize_with = "deserialize_label_agents"
    )]
    pub agents: String,
    #[serde(
        default = "default_switcher_label_ssh",
        deserialize_with = "deserialize_label_ssh"
    )]
    pub ssh: String,
}

impl Default for SwitcherLabels {
    fn default() -> Self {
        Self {
            local: default_switcher_label_local(),
            agents: default_switcher_label_agents(),
            ssh: default_switcher_label_ssh(),
        }
    }
}

/// The umux Livebar block (v2.0.0, #177–#184): the system-bar presence gate
/// plus the one segment config that drives the panel, the tray menu labels
/// and the Settings preview — one config, three surfaces (plan decision 8).
#[derive(Serialize, Deserialize, PartialEq, Eq, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LivebarSettings {
    /// The tray/menu-bar icon gate. Default ON (the recorded PO exception);
    /// OFF removes the tray icon entirely (B2's create/remove lifecycle).
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// The ordered segment config — filtered to the known 9
    /// ([`LIVEBAR_SEGMENTS`]), order preserved, deduped; a non-array or an
    /// empty result falls back to the default three.
    #[serde(
        default = "default_livebar_segments",
        deserialize_with = "deserialize_livebar_segments"
    )]
    pub segments: Vec<String>,
}

impl Default for LivebarSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            segments: default_livebar_segments(),
        }
    }
}

/// The Storestation block of the settings (v1.7.0). Phase 7 (#89) completes
/// the section: daemon toggle + autostart + the live status row.
#[derive(Serialize, Deserialize, PartialEq, Eq, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct StorestationSettings {
    /// The daemon toggle — default OFF, Storestation is opt-in (PRD story
    /// 108). OFF = every session opens in-process, byte-identical to the
    /// pre-Storestation behavior.
    #[serde(default)]
    pub daemon_enabled: bool,
    /// The autostart toggle (#89, PRD story 109) — default OFF everywhere.
    /// ON = the OS starts `umux-storestation run` headless at login (Windows
    /// HKCU Run key / macOS LaunchAgent / Linux systemd user unit). The
    /// MECHANISM is installed/removed by the dedicated invoke command, not
    /// by an ordinary save — this field only REMEMBERS the choice.
    #[serde(default)]
    pub autostart_enabled: bool,
}

/// Serde default for `default_launch_mode`: the GUI is what umux launches
/// until the TUI exists (v1.7.0).
fn default_launch_mode() -> String {
    "gui".into()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            notifications_enabled: true,
            agent_status_enabled: true,
            session_restore_enabled: true,
            ports_tooltip_enabled: true,
            default_launch_mode: default_launch_mode(),
            show_tab_branch: true,
            show_tab_folders: false,
            default_shell: None,
            sidebar_width: None,
            storestation: StorestationSettings::default(),
            agents_view_placement: default_agents_view_placement(),
            agents_view_split_height: None,
            switcher_labels: SwitcherLabels::default(),
            livebar: LivebarSettings::default(),
            accent: None,
            bg: None,
            shortcuts: BTreeMap::new(),
        }
    }
}

/// Parse settings from their JSON text form. A corrupted file yields defaults
/// rather than an error: a bad write must never block startup.
pub fn parse_settings(text: &str) -> Settings {
    parse_settings_with_status(text).0
}

/// Parse settings, also reporting whether a fallback to defaults occurred
/// (same status vocabulary as the workspace config so the caller can warn once).
pub fn parse_settings_with_status(text: &str) -> (Settings, ConfigStatus) {
    match serde_json::from_str::<Settings>(text) {
        Ok(settings) => (settings, ConfigStatus::Ok),
        Err(_) => (Settings::default(), ConfigStatus::Corrupted),
    }
}

/// User-facing warning text for a settings fallback, or `None` when silent.
/// Only `Corrupted` downgraded the user's choices without their action.
pub fn settings_fallback_warning(status: ConfigStatus) -> Option<&'static str> {
    match status {
        ConfigStatus::Corrupted => Some(
            "umux could not read its settings file (it was corrupt or unreadable) \
             and fell back to default settings.",
        ),
        ConfigStatus::Ok | ConfigStatus::Missing => None,
    }
}

/// Serialize settings to their JSON text form.
pub fn serialize_settings(settings: &Settings) -> String {
    serde_json::to_string(settings).expect("Settings is always serializable")
}

/// Thin fs wrapper: owns the settings file path and (de)serializes via the
/// pure layer. Lives next to workspaces.json in the same config directory.
pub struct SettingsStore {
    path: PathBuf,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// Load the settings, or defaults if the file is missing or unreadable.
    pub fn load(&self) -> Settings {
        self.load_with_status().0
    }

    /// Load the settings and report whether a fallback occurred. `Missing` =
    /// no file (normal first run, silent); `Corrupted` = the file existed but
    /// could not be parsed (caller should warn the user); `Ok` = parsed.
    pub fn load_with_status(&self) -> (Settings, ConfigStatus) {
        match std::fs::read_to_string(&self.path) {
            Ok(text) => parse_settings_with_status(&text),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                (Settings::default(), ConfigStatus::Missing)
            }
            // Unreadable for any other reason (permissions, I/O) is treated as
            // a fallback too: the user should know their settings were reset.
            Err(_) => (Settings::default(), ConfigStatus::Corrupted),
        }
    }

    /// Persist the settings: ensure the parent dir exists, serialize, write.
    pub fn save(&self, settings: &Settings) -> std::io::Result<()> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&self.path, serialize_settings(settings))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // T-S1 (#27 — defaults: everything on). Analytics is always on and has
    //   no Settings switch (product decision, HITL follow-up; since the
    //   2026-11-14 CounterAPI move the launch counter lives in the frontend
    //   and the settings schema holds no analytics field at all).
    #[test]
    fn defaults_enable_every_feature() {
        let d = Settings::default();
        assert!(d.notifications_enabled, "notifications default ON");
        assert!(d.agent_status_enabled, "agent status default ON");
        assert!(d.session_restore_enabled, "session restore default ON");
        assert!(d.ports_tooltip_enabled, "ports tooltip default ON (#43)");
        // #80/#81 (v1.6.0): the sidebar-display switches default OFF — a
        // fresh install looks exactly like pre-v1.6.0.
        assert!(d.show_tab_branch, "tab branches visible by default (#80)");
        assert!(!d.show_tab_folders, "show-tab-folders default OFF (#81)");
        // Quickupdate 2026-09-12: analytics is ALWAYS on — the old
        // analyticsEnabled kill switch is gone from the schema. A stale key
        // in an old settings.json parses as an unknown field: tolerated, no
        // fallback, and nothing reads it anymore.
        let (stale, status) = parse_settings_with_status(r#"{"analyticsEnabled":false}"#);
        assert_eq!(stale, Settings::default());
        assert_eq!(status, ConfigStatus::Ok, "stale key must not trip the fallback");
    }

    // T-S2 (#27 AC4 — settings round-trip through the pure layer):
    //   Input:  explicitly non-default Settings.
    //   Output: serialize -> parse yields identical values.
    #[test]
    fn serialize_round_trips_settings() {
        let s = Settings {
            notifications_enabled: false,
            agent_status_enabled: false,
            session_restore_enabled: false,
            ports_tooltip_enabled: false,
            default_launch_mode: "tui".into(),
            show_tab_branch: true,
            show_tab_folders: true,
            default_shell: None,
            sidebar_width: Some(320),
            storestation: StorestationSettings::default(),
            agents_view_placement: "separate".into(),
            agents_view_split_height: Some(180),
            switcher_labels: SwitcherLabels {
                local: "Local".into(),
                agents: "Agents".into(),
                ssh: "SSH".into(),
            },
            livebar: LivebarSettings::default(),
            accent: None,
            bg: None,
            shortcuts: BTreeMap::new(),
        };

        let text = serialize_settings(&s);
        let back = parse_settings(&text);

        assert_eq!(back, s);
    }

    // T-S3 (#27 AC4 — corrupt file falls back to defaults, no panic):
    //   Input:  garbage text.
    //   Output: default Settings AND status Corrupted (so startup can warn).
    #[test]
    fn parse_corrupted_returns_defaults_and_corrupted() {
        let (s, status) = parse_settings_with_status("this is { not settings");

        assert_eq!(s, Settings::default());
        assert_eq!(status, ConfigStatus::Corrupted);
    }

    // T-S4 (partial file — a `{}` or hand-trimmed file loads the serde
    //   defaults, NOT an error): the per-field `default = "default_true"`
    //   wiring is what keeps a half-written file from disabling notifications.
    #[test]
    fn parse_empty_object_uses_field_defaults() {
        let (s, status) = parse_settings_with_status("{}");

        assert_eq!(s, Settings::default());
        assert_eq!(status, ConfigStatus::Ok, "valid JSON shape — no fallback");
    }

    // T-S5 (first run — settings file does not exist yet):
    //   Output: defaults AND status Missing — silent, distinct from Corrupted.
    #[test]
    fn load_missing_file_returns_defaults_missing() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));

        let (s, status) = store.load_with_status();

        assert_eq!(s, Settings::default());
        assert_eq!(status, ConfigStatus::Missing);
    }

    // T-S6 (#27 AC4 — persistence survives the filesystem):
    //   Input:  non-default settings saved to a real temp file.
    //   Output: a fresh store at the same path loads them back.
    #[test]
    fn save_then_load_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let s = Settings {
            notifications_enabled: false,
            agent_status_enabled: true,
            session_restore_enabled: true,
            ports_tooltip_enabled: true,
            default_launch_mode: "gui".into(),
            show_tab_branch: false,
            show_tab_folders: false,
            default_shell: Some("/bin/bash".into()),
            sidebar_width: Some(480),
            storestation: StorestationSettings::default(),
            agents_view_placement: "docked".into(),
            agents_view_split_height: Some(220),
            switcher_labels: SwitcherLabels {
                local: "Miejsce".into(),
                agents: "Agenci".into(),
                ssh: "SSH".into(),
            },
            livebar: LivebarSettings {
                enabled: false,
                segments: vec!["unread".into(), "folder".into()],
            },
            accent: None,
            bg: None,
            shortcuts: BTreeMap::new(),
        };

        SettingsStore::new(path.clone()).save(&s).unwrap();
        let back = SettingsStore::new(path).load();

        assert_eq!(back, s);
    }

    // T-S7 (wire format — the TS frontend reads camelCase keys):
    //   Input:  default Settings.
    //   Output: JSON carries notificationsEnabled etc., never snake_case.
    #[test]
    fn serialize_uses_camel_case_matching_frontend() {
        let text = serialize_settings(&Settings::default());

        assert!(
            text.contains("\"notificationsEnabled\""),
            "expected camelCase notificationsEnabled, got: {text}"
        );
        assert!(
            text.contains("\"agentStatusEnabled\""),
            "expected camelCase agentStatusEnabled, got: {text}"
        );
        assert!(
            text.contains("\"sessionRestoreEnabled\""),
            "expected camelCase sessionRestoreEnabled, got: {text}"
        );
        assert!(
            text.contains("\"portsTooltipEnabled\""),
            "expected camelCase portsTooltipEnabled, got: {text}"
        );
        // #80/#81 wire keys the TS frontend coerces.
        assert!(text.contains("\"showTabBranch\""), "got: {text}");
        assert!(text.contains("\"showTabFolders\""), "got: {text}");
        assert!(
            !text.contains("notifications_enabled"),
            "snake_case leaked into wire JSON: {text}"
        );
    }

    // T-S8 (#27 AC4 — only a Corrupted fallback speaks up):
    //   Mirrors fallback_warning's contract: Missing (first run) and Ok
    //   stay silent; only Corrupted produces a user-facing message.
    #[test]
    fn settings_fallback_warning_only_for_corrupted() {
        assert_eq!(settings_fallback_warning(ConfigStatus::Ok), None);
        assert_eq!(settings_fallback_warning(ConfigStatus::Missing), None);
        let msg = settings_fallback_warning(ConfigStatus::Corrupted);
        assert!(msg.is_some(), "Corrupted must yield a warning");
        assert!(msg.unwrap().to_lowercase().contains("settings"));
    }

    // T-S9 (#60 — default-launch-mode: `umux config set default-launch-mode`
    // persists the launch choice the v1.7.0 TUI launcher will read; until
    // then nothing consumes it, and the GUI stays the default).
    #[test]
    fn default_launch_mode_defaults_to_gui_and_round_trips() {
        assert_eq!(
            Settings::default().default_launch_mode,
            "gui",
            "the GUI is the launch mode until the TUI exists"
        );

        let s = Settings {
            default_launch_mode: "tui".into(),
            ..Settings::default()
        };
        let text = serialize_settings(&s);
        assert!(
            text.contains("\"defaultLaunchMode\""),
            "wire key is camelCase like the rest, got: {text}"
        );
        assert_eq!(parse_settings(&text).default_launch_mode, "tui");

        // A file written before the field existed (or hand-trimmed) loads
        // with the gui default, same as the other defaulted fields.
        let (back, status) = parse_settings_with_status("{\"notificationsEnabled\":false}");
        assert_eq!(back.default_launch_mode, "gui");
        assert_eq!(status, ConfigStatus::Ok, "valid JSON shape — no fallback");
    }

    // T-S10 (#77 — default-shell: None is "Auto" (the backend fallback chain
    // untouched); Some(cmd) is a concrete shell or custom command that must
    // round-trip verbatim, because it later rides pty_open untouched).
    #[test]
    fn default_shell_defaults_to_auto_and_round_trips() {
        assert_eq!(
            Settings::default().default_shell,
            None,
            "a fresh install is Auto — today's shell"
        );

        // Auto round-trips as an explicit null (not a missing key).
        let text = serialize_settings(&Settings::default());
        assert!(
            text.contains("\"defaultShell\":null"),
            "Auto must serialize as defaultShell:null, got: {text}"
        );

        // A picked shell survives save/load unchanged.
        let s = Settings {
            default_shell: Some("/usr/bin/fish".into()),
            ..Settings::default()
        };
        let back = parse_settings(&serialize_settings(&s));
        assert_eq!(back, s);

        // A file written before the field existed loads as Auto, not an
        // error — same per-field-default contract as every other toggle.
        let (back, status) = parse_settings_with_status("{\"notificationsEnabled\":false}");
        assert_eq!(back.default_shell, None);
        assert_eq!(status, ConfigStatus::Ok, "valid JSON shape — no fallback");
    }

    // Sidebar-width contract (2026-09-16, "sidebar comes back at its old
    //   size"): `sidebar_width` is a u32, so serde rejects a fractional
    //   payload — and that fails the WHOLE struct parse, meaning the
    //   frontend's save_settings write is dropped entirely. The frontend
    //   therefore rounds dragged widths to whole px before saving; this
    //   test pins the serde side of that contract.
    #[test]
    fn sidebar_width_whole_numbers_round_trip_fractions_rejected() {
        // A whole-px width parses fine and round-trips.
        let (s, status) = parse_settings_with_status("{\"sidebarWidth\":600}");
        assert_eq!(status, ConfigStatus::Ok);
        assert_eq!(s.sidebar_width, Some(600));

        // A fractional width fails the WHOLE parse — defaults + Corrupted.
        let (_, status) = parse_settings_with_status("{\"sidebarWidth\":600.5}");
        assert_eq!(status, ConfigStatus::Corrupted, "u32 must reject 600.5");
    }

    // T-AUTOSTART (#89, v1.7.0 phase 7 — the settings-store half of "toggle
    // persists; enable→disable removes the mechanism fully"): the flag
    // defaults OFF everywhere (opt-in like the daemon toggle), round-trips
    // verbatim (an enabled autostart must survive a reload or the next save
    // would silently uninstall the OS mechanism), carries the camelCase
    // wire key the frontend coerces, and a pre-#89 file (the block without
    // the flag) loads with autostart OFF — no schema migration.
    #[test]
    fn storestation_autostart_defaults_off_and_round_trips() {
        assert!(
            !Settings::default().storestation.autostart_enabled,
            "autostart is opt-in on every platform"
        );

        // The persisted toggle survives save/load unchanged.
        let mut settings = Settings::default();
        settings.storestation.autostart_enabled = true;
        let back = parse_settings(&serialize_settings(&settings));
        assert!(back.storestation.autostart_enabled);
        assert!(!back.storestation.daemon_enabled, "the daemon toggle is untouched");

        // Wire key: camelCase, like every Storestation field.
        let text = serialize_settings(&Settings::default());
        assert!(
            text.contains("\"autostartEnabled\""),
            "expected camelCase autostartEnabled, got: {text}"
        );

        // A pre-#89 settings.json loads with autostart OFF, status Ok —
        // the additive-fields rule.
        let (back, status) =
            parse_settings_with_status(r#"{"storestation":{"daemonEnabled":true}}"#);
        assert!(back.storestation.daemon_enabled);
        assert!(!back.storestation.autostart_enabled);
        assert_eq!(status, ConfigStatus::Ok, "valid JSON shape — no fallback");
    }

    // --- v2.0.0 (#146): agents view / switcher labels / livebar -------------------

    // AC1 (the additive rule, round-trip): a settings.json written by v1.9.1
    // (none of the new keys) loads with placement "off", the labels at their
    // defaults and the livebar block ON with the default row — and persists
    // through a real file on disk (tmpdir).
    #[test]
    fn v1_9_1_settings_load_with_the_v2_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        // Exactly the keys v1.9.1 wrote (the block shape shipped through
        // v1.9.1; the new v2.0.0 keys are absent).
        std::fs::write(
            &path,
            r#"{"notificationsEnabled":true,"agentStatusEnabled":true,
               "sessionRestoreEnabled":true,"portsTooltipEnabled":true,
               "defaultLaunchMode":"gui","showTabBranch":true,
               "showTabFolders":false,"defaultShell":null,"sidebarWidth":null,
               "storestation":{"daemonEnabled":false,"autostartEnabled":false}}"#,
        )
        .unwrap();

        let s = SettingsStore::new(path.clone()).load();

        assert_eq!(s.agents_view_placement, "off");
        assert_eq!(s.agents_view_split_height, None);
        assert_eq!(s.switcher_labels, SwitcherLabels::default());
        assert_eq!(s.livebar, LivebarSettings::default());
        assert!(s.livebar.enabled, "the Livebar is ON by default (PO exception)");
        assert_eq!(
            s.livebar.segments,
            ["agent-status", "workspace", "folder"],
            "the default row: Agent Status | Workspace | Folder"
        );

        // And the file round-trips: a save/load cycle keeps the same defaults.
        SettingsStore::new(path).save(&s).unwrap();
        let back = SettingsStore::new(dir.path().join("settings.json")).load();
        assert_eq!(back, s);
    }

    // AC2 (coercion by the shape rules): junk placement → "off"; blank labels
    // fall back per-label; unknown/duplicate segments are filtered keeping
    // first occurrence order; a non-array segment list takes the default three.
    #[test]
    fn v2_fields_coerce_junk_by_the_shape_rules() {
        // Placement: the enum whitelist.
        let s = parse_settings(r#"{"agentsViewPlacement":"junk"}"#);
        assert_eq!(s.agents_view_placement, "off");
        let s = parse_settings(r#"{"agentsViewPlacement":42}"#);
        assert_eq!(s.agents_view_placement, "off");
        for known in AGENTS_VIEW_PLACEMENTS {
            let s = parse_settings(&format!(r#"{{"agentsViewPlacement":"{known}"}}"#));
            assert_eq!(s.agents_view_placement, known);
        }

        // Labels: a blank field falls back to ITS default only.
        let s = parse_settings(
            r#"{"switcherLabels":{"local":"  ","agents":"Team","ssh":""}}"#,
        );
        assert_eq!(s.switcher_labels.local, "Local");
        assert_eq!(s.switcher_labels.agents, "Team", "a non-blank rename survives");
        assert_eq!(s.switcher_labels.ssh, "SSH");
        // A non-string label, and a missing block, coerce the same way.
        let s = parse_settings(r#"{"switcherLabels":{"agents":7}}"#);
        assert_eq!(s.switcher_labels.agents, "Agents");
        assert_eq!(parse_settings("{}").switcher_labels, SwitcherLabels::default());

        // Segments: unknown entries filtered, duplicates dropped, first
        // occurrence order kept.
        let s = parse_settings(
            r#"{"livebar":{"enabled":true,"segments":["folder","bogus","agent-status","folder","unread"]}}"#,
        );
        assert_eq!(
            s.livebar.segments,
            ["folder", "agent-status", "unread"],
            "unknown dropped, dup dropped, order kept"
        );
        // Non-array → the default three.
        let s = parse_settings(r#"{"livebar":{"segments":"agent-status"}}"#);
        assert_eq!(s.livebar.segments, DEFAULT_LIVEBAR_SEGMENTS);
        // Everything junk (or an explicit empty list) → the default three:
        // the header-less row needs at least one segment.
        let s = parse_settings(r#"{"livebar":{"segments":["nope","also-nope"]}}"#);
        assert_eq!(s.livebar.segments, DEFAULT_LIVEBAR_SEGMENTS);
        let s = parse_settings(r#"{"livebar":{"segments":[]}}"#);
        assert_eq!(s.livebar.segments, DEFAULT_LIVEBAR_SEGMENTS);
        // Junk placement inside the livebar block never trips the fallback:
        // enabled:false survives (the gate drives B2's tray lifecycle).
        let s = parse_settings(r#"{"livebar":{"enabled":false}}"#);
        assert!(!s.livebar.enabled);
        assert_eq!(s.livebar.segments, DEFAULT_LIVEBAR_SEGMENTS);
    }

    // AC4 (the wire-shape parity pattern, Rust half): Settings::default
    // serializes EXACTLY the wire keys and values the TS defaultSettings
    // pins — byte-for-byte on every new key.
    #[test]
    fn v2_defaults_serialize_with_the_camel_case_wire_shape() {
        let text = serialize_settings(&Settings::default());
        assert!(
            text.contains(r#""agentsViewPlacement":"off""#),
            "got: {text}"
        );
        assert!(
            text.contains(r#""agentsViewSplitHeight":null"#),
            "got: {text}"
        );
        assert!(
            text.contains(
                r#""switcherLabels":{"local":"Local","agents":"Agents","ssh":"SSH"}"#
            ),
            "got: {text}"
        );
        assert!(
            text.contains(
                r#""livebar":{"enabled":true,"segments":["agent-status","workspace","folder"]}"#
            ),
            "got: {text}"
        );
    }

    // The split height is a u32 like sidebarWidth: a fractional payload
    // fails the WHOLE parse (the same contract the frontend rounds away).
    #[test]
    fn agents_view_split_height_whole_numbers_round_trip_fractions_rejected() {
        let (s, status) = parse_settings_with_status(r#"{"agentsViewSplitHeight":180}"#);
        assert_eq!(status, ConfigStatus::Ok);
        assert_eq!(s.agents_view_split_height, Some(180));
        let (_, status) = parse_settings_with_status(r#"{"agentsViewSplitHeight":180.5}"#);
        assert_eq!(status, ConfigStatus::Corrupted, "u32 must reject 180.5");
    }

    // --- v2.1.0 (#139): the accent field ---------------------------------------

    // AC1 (the additive rule): every pre-v2.1.0 settings.json (no `accent`
    // key) loads unchanged with the field at None, stays Ok (no fallback),
    // and an untouched round-trip of the defaults keeps the same values.
    #[test]
    fn pre_v2_1_0_settings_load_unchanged_and_default_round_trips() {
        // The exact shape v2.0.x wrote (the new key absent).
        let (s, status) = parse_settings_with_status(
            r#"{"notificationsEnabled":false,"defaultShell":null,"livebar":{"enabled":true,"segments":["unread"]}}"#,
        );
        assert_eq!(status, ConfigStatus::Ok, "a missing accent is not junk");
        assert_eq!(s.accent, None, "no accent key = the default blue");
        assert!(!s.notifications_enabled, "the rest of the file is untouched");

        // An explicit null (what a save of a default writes) reads the same.
        let (s, _) = parse_settings_with_status(r#"{"accent":null}"#);
        assert_eq!(s.accent, None);

        // Untouched round-trip: defaults in, save, load, defaults out.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let defaults = Settings::default();
        SettingsStore::new(path.clone()).save(&defaults).unwrap();
        assert_eq!(SettingsStore::new(path).load(), defaults);
    }

    // AC1 (wire shape) + the strict-hex round trip: a set accent persists
    // through save/load verbatim, and the wire key is the bare `accent`.
    #[test]
    fn accent_strict_hex_round_trips() {
        assert_eq!(Settings::default().accent, None, "the default is the default blue");

        let s = Settings { accent: Some("#2f7d52".into()), ..Settings::default() };
        let text = serialize_settings(&s);
        assert!(text.contains(r##""accent":"#2f7d52""##), "got: {text}");
        assert_eq!(parse_settings(&text), s);

        // The default serializes as an explicit null (the defaultShell
        // precedent) — never a missing key.
        let text = serialize_settings(&Settings::default());
        assert!(text.contains(r#""accent":null"#), "got: {text}");
    }

    // AC (junk-tolerant LOAD): anything that is not a strict lowercase
    // #rrggbb coerces to None — a hand-edited settings.json can never
    // poison the field, and the rest of the file always survives.
    #[test]
    fn accent_junk_coerces_to_none_on_load() {
        for junk in [
            "\"red\"",        // a named color
            "\"#fff\"",       // the short form
            "\"#GGGGGG\"",    // non-hex digits
            "\"#2F7D52\"",    // uppercase (SET is strict; LOAD keeps the contract)
            "\"2f7d52\"",     // missing the '#'
            "\"#2f7d52aa\"",  // eight digits
            "5",              // a non-string
        ] {
            let doc = format!(r#"{{"accent":{junk},"notificationsEnabled":false}}"#);
            let (s, status) = parse_settings_with_status(&doc);
            assert_eq!(s.accent, None, "junk {junk} must coerce to None");
            assert_eq!(status, ConfigStatus::Ok, "junk {junk} must NOT trip the fallback");
            assert!(!s.notifications_enabled, "the rest of the file survives {junk}");
        }
    }

    // AC (the strict-hex test itself — the shared set/load contract):
    #[test]
    fn is_strict_accent_hex_accepts_only_lowercase_six_digit_hex() {
        assert!(is_strict_accent_hex("#2f7d52"));
        assert!(is_strict_accent_hex("#000000"));
        assert!(is_strict_accent_hex("#abcdef"));
        for junk in ["", "#", "#fff", "#2F7D52", "#gggggg", "2f7d52", "#2f7d520", "#2f7d5"] {
            assert!(!is_strict_accent_hex(junk), "{junk} must be refused");
        }
    }

    // --- v2.1.0 PO round 3 (#166): the bg field -----------------------------
    //
    // The accent contract verbatim against the INDEPENDENT bg field: `None`
    // (the stylesheet's own surfaces) or a strict lowercase `#rrggbb` the
    // --bg-* family blends toward (the frontend's src/appBg.ts).

    // AC1 (the additive rule): a pre-#166 file (no `bg` key) loads Ok with
    // None — and the round trip keeps the two strict-hex fields apart (the
    // wire key is the bare `bg`; setting one never carries the other).
    #[test]
    fn bg_is_additive_round_trips_and_stays_independent_of_accent() {
        // The shape every pre-#166 file has: accent possibly set, bg absent.
        let (s, status) = parse_settings_with_status(r##"{"accent":"#2f7d52"}"##);
        assert_eq!(status, ConfigStatus::Ok, "a missing bg is not junk");
        assert_eq!(s.bg, None, "no bg key = the stylesheet's own surfaces");
        assert_eq!(s.accent.as_deref(), Some("#2f7d52"), "accent untouched");

        // A strict hex round-trips verbatim under the bare wire key, beside
        // — never instead of — the accent.
        let s = Settings {
            accent: Some("#6aa0ff".into()),
            bg: Some("#112233".into()),
            ..Settings::default()
        };
        let text = serialize_settings(&s);
        assert!(text.contains(r##""bg":"#112233""##), "got: {text}");
        assert!(text.contains(r##""accent":"#6aa0ff""##), "got: {text}");
        assert_eq!(parse_settings(&text), s);

        // The default serializes as an explicit null (the accent precedent).
        let text = serialize_settings(&Settings::default());
        assert!(text.contains(r#""bg":null"#), "got: {text}");
    }

    // AC (junk-tolerant LOAD): anything that is not a strict lowercase
    // #rrggbb coerces to None — never poisoning the field, never tripping
    // the fallback, never touching the rest (the accent included).
    #[test]
    fn bg_junk_coerces_to_none_on_load() {
        for junk in [
            "\"red\"",       // a named color
            "\"#fff\"",      // the short form
            "\"#GGGGGG\"",   // non-hex digits
            "\"#1122FF\"",   // uppercase (SET is strict; LOAD keeps the contract)
            "\"112233\"",    // missing the '#'
            "\"#1122334\"",  // seven digits
            "5",             // a non-string
        ] {
            let doc = format!(r##"{{"bg":{junk},"accent":"#2f7d52","notificationsEnabled":false}}"##);
            let (s, status) = parse_settings_with_status(&doc);
            assert_eq!(s.bg, None, "junk {junk} must coerce to None");
            assert_eq!(status, ConfigStatus::Ok, "junk {junk} must NOT trip the fallback");
            assert_eq!(s.accent.as_deref(), Some("#2f7d52"), "accent survives {junk}");
            assert!(!s.notifications_enabled, "the rest of the file survives {junk}");
        }
    }

    // --- v2.2.0 (#172): the shortcuts map ------------------------------------
    //
    // ONE settings field for the whole rebinding surface: action id ->
    // canonical chord under the camelCase key `shortcuts`. LOAD is
    // junk-tolerant PER ENTRY; SET is strict (the CLI's `settings set
    // shortcut-<id>`); absent key / empty map = every action on its default.
    // The id list, the default table and the chord grammar are the SHARED
    // CONTRACT with src/actionRegistry.ts — this suite and the TS
    // actionRegistry suite pin both sides (drift fails one of them).

    // AC (the chord grammar itself — the shared set/load contract): exactly
    // the three rebinding families plus the Meta+, settings slot, exact-case.
    #[test]
    fn is_valid_chord_accepts_only_the_families() {
        for chord in [
            "Ctrl+Shift+A",
            "Ctrl+Shift+Z",
            "Ctrl+Shift+5",
            "Ctrl+Shift+0",
            "Ctrl+Shift+ArrowUp",
            "Ctrl+Shift+ArrowDown",
            "Ctrl+Shift+ArrowLeft",
            "Ctrl+Shift+ArrowRight",
            "Meta+,",
        ] {
            assert!(is_valid_chord(chord), "{chord} must be accepted");
        }
        for junk in [
            "Ctrl+N",            // plain Ctrl+letter — the shell's keys
            "Q",                 // bare key
            "Shift+Q",
            "Alt+Shift+Q",
            "Meta+Q",
            "Ctrl+,",            // the comma slot is Meta-only
            "Ctrl+Shift+q",      // exact-case: a lowercase letter is junk
            "ctrl+shift+q",
            "CTRL+SHIFT+Q",
            "Ctrl+Shift+Arrowup", // arrow names are exact
            "Ctrl+Shift+AB",      // two letters
            "Ctrl+Shift+F1",      // not a letter/digit/arrow
            "Ctrl+Shift+",        // empty key
            "Ctrl+Shift",         // two parts only
            "Meta+;",             // the settings slot is the comma, nothing else
            "",
            "default",
        ] {
            assert!(!is_valid_chord(junk), "{junk} must be refused");
        }
    }

    // The default table: one entry per action, exactly the chords the
    // frontend's ActionRegistry ships; an unknown id has no default.
    #[test]
    fn default_shortcuts_cover_every_action_in_store_order() {
        let ids: Vec<&str> = DEFAULT_SHORTCUTS.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, SHORTCUT_ACTIONS, "one default per action, in order");
        for (id, chord) in DEFAULT_SHORTCUTS {
            assert_eq!(default_shortcut(id), Some(chord));
            assert!(is_valid_chord(chord), "every default passes the grammar: {chord}");
        }
        assert_eq!(default_shortcut("not-an-action"), None);
    }

    // AC (decision 5): the conflict names the exact OTHER action whose
    // EFFECTIVE binding — saved override, else default — equals the chord,
    // never the excluded one.
    #[test]
    fn find_shortcut_conflict_names_the_effective_other_action() {
        // Against the defaults.
        assert_eq!(
            find_shortcut_conflict(&BTreeMap::new(), "Ctrl+Shift+N", "split-vertical"),
            Some("new-workspace")
        );
        assert_eq!(
            find_shortcut_conflict(&BTreeMap::new(), "Meta+,", "new-tab"),
            Some("open-settings")
        );
        // A free chord conflicts with nothing.
        assert_eq!(
            find_shortcut_conflict(&BTreeMap::new(), "Ctrl+Shift+Q", "split-vertical"),
            None
        );
        // Excluding the taken action itself is never a conflict.
        assert_eq!(
            find_shortcut_conflict(&BTreeMap::new(), "Ctrl+Shift+N", "new-workspace"),
            None
        );
        // An override makes its chord taken and its DEFAULT free again.
        let mut overrides = BTreeMap::new();
        overrides.insert("close-panel".to_string(), "Ctrl+Shift+Q".to_string());
        assert_eq!(
            find_shortcut_conflict(&overrides, "Ctrl+Shift+Q", "split-vertical"),
            Some("close-panel")
        );
        assert_eq!(
            find_shortcut_conflict(&overrides, "Ctrl+Shift+W", "split-vertical"),
            None,
            "the overridden action's old default is free"
        );
    }

    // AC1 (the additive rule): a pre-v2.2.0 file (no `shortcuts` key) loads
    // Ok with an empty map, and an untouched round-trip stays byte-identical.
    #[test]
    fn shortcuts_absent_key_loads_defaults_and_round_trips_byte_identically() {
        let pre_v220 = r##"{"notificationsEnabled":false,"accent":"#2f7d52"}"##;
        let (s, status) = parse_settings_with_status(pre_v220);
        assert_eq!(status, ConfigStatus::Ok, "a missing shortcuts key is not junk");
        assert!(s.shortcuts.is_empty());
        assert!(!s.notifications_enabled, "the rest of the file survives");
        assert_eq!(s.accent.as_deref(), Some("#2f7d52"));

        // The round trip: same bytes in -> same Settings -> same bytes out,
        // and serializing the SAME settings twice is byte-identical.
        let text = serialize_settings(&s);
        assert_eq!(parse_settings(&text), s);
        assert_eq!(serialize_settings(&parse_settings(&text)), text);
        let s2 = Settings { shortcuts: s.shortcuts.clone(), ..s.clone() };
        assert_eq!(serialize_settings(&s2), serialize_settings(&s2));
    }

    // AC (junk-tolerant LOAD, PER ENTRY): an unknown id, a malformed chord
    // or a non-string chord drops ALONE — the other entries and the rest of
    // the file always survive; a non-object value is an empty map; nothing
    // trips the corrupted fallback.
    #[test]
    fn shortcuts_junk_coerces_per_entry_on_load() {
        let doc = r#"{"notificationsEnabled":false,"shortcuts":{
            "new-workspace":"Ctrl+Shift+D",
            "not-an-action":"Ctrl+Shift+D",
            "close-panel":"Ctrl+W",
            "toggle-zoom":"ctrl+shift+z",
            "jump-to-unread":"Ctrl+Shift+U",
            "split-horizontal":42
        }}"#;
        let (s, status) = parse_settings_with_status(doc);
        assert_eq!(status, ConfigStatus::Ok, "junk entries must NOT trip the fallback");
        let got: Vec<(&str, &str)> = s.shortcuts.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        assert_eq!(
            got,
            vec![("jump-to-unread", "Ctrl+Shift+U"), ("new-workspace", "Ctrl+Shift+D")],
            "only the valid entries survive (BTreeMap order)"
        );
        assert!(!s.notifications_enabled, "the rest of the file survives");

        for junk in ["5", "[]", "\"x\"", "null"] {
            let doc = format!(r#"{{"shortcuts":{junk}}}"#);
            let (s, status) = parse_settings_with_status(&doc);
            assert!(s.shortcuts.is_empty(), "{junk} must coerce to an empty map");
            assert_eq!(status, ConfigStatus::Ok, "{junk} must NOT trip the fallback");
        }
    }

    // AC1's wire shape: the map is a JSON object under the bare `shortcuts`
    // key, and the BTreeMap keeps a same-settings file byte-stable (a std
    // HashMap would reshuffle the bytes on every save).
    #[test]
    fn shortcuts_serialize_as_an_object_and_stay_byte_stable() {
        let mut overrides = BTreeMap::new();
        // Inserted out of sorted order on purpose: BTreeMap serializes the
        // sorted order, deterministically.
        overrides.insert("split-vertical".to_string(), "Ctrl+Shift+Q".to_string());
        overrides.insert("new-workspace".to_string(), "Ctrl+Shift+D".to_string());
        let s = Settings { shortcuts: overrides, ..Settings::default() };

        let text = serialize_settings(&s);
        assert!(
            text.contains(r#""shortcuts":{"new-workspace":"Ctrl+Shift+D","split-vertical":"Ctrl+Shift+Q"}"#),
            "sorted, byte-stable object: {text}"
        );
        assert_eq!(serialize_settings(&parse_settings(&text)), text);

        // The default serializes as an explicit empty object — never a
        // missing key (the accent null precedent).
        let text = serialize_settings(&Settings::default());
        assert!(text.contains(r#""shortcuts":{}"#), "got: {text}");
    }
}
