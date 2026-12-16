//! StoreCore — umux's shared store library (#58, story 74).
//!
//! Everything that defines the persisted workspace/settings state lives here,
//! in ONE crate with no Tauri dependency: the workspace model (workspaces,
//! groups, order, tabs, panels, layout), `WorkspaceStore`, `SettingsStore`,
//! the pure (de)serialization layer with its corrupted-file fallback, and the
//! per-OS config-directory resolution. The Tauri app consumes the library,
//! and the upcoming `umux` CLI will write the very same files through the
//! very same code — one implementation of the format, so app and CLI can
//! never corrupt each other's stores.
//!
//! Module map (mirrors the app crate's layout before the extraction):
//! - [`workspace_store`] — workspace model + persistence.
//! - [`settings_store`] — feature toggles + persistence.
//! - [`paths`] — per-OS config directory + the one-time legacy migration.
//! - [`exchange`] — the neutral exchange format export/import speak (#61).
//! - [`cmux_import`] — the Rust cmux importer (parse → plan → apply, #63).
//! - [`herdr_import`] — the Rust herdr importer (the cmux twin's sibling,
//!   v2.1.0 #65: same pipeline, shared machinery, `from herdr` suffix).
//! - [`transfer`] — the Desktop↔Terminal workspace-state merge (B7, v1.9.0).

pub mod cmux_import;
pub mod exchange;
pub mod herdr_import;
pub mod paths;
pub mod settings_store;
pub mod transfer;
pub mod workspace_store;
