//! herdr_import — the read-only file bridge for the herdr importer
//! (v2.1.0, #66), mirroring `src-tauri/src/cmux_import.rs` (the cmux
//! bridge): the importer's logic is pure, so this module is the thin
//! boundary that reads herdr's saved session file and hands its CONTENTS to
//! the caller as a string.
//!
//! Per-platform location convention (best-effort — herdr's file layout is
//! unofficial; this is the same convention the CLI importer keeps in step
//! with, `src-tauri/cli/src/main.rs`):
//! - Linux: `~/.config/herdr/…`
//! - macOS: `~/Library/Application Support/herdr/…`
//! - Windows: `%APPDATA%/herdr/…` (i.e. `~/AppData/Roaming/herdr/…`)
//!
//! The live session store inside that directory is `session.json` (picked by
//! the pure, unit-tested [`pick_session_store`]; backups like
//! `session-previous.json` are skipped).
//!
//! STRICTLY READ-ONLY (story #66): `fs::read_to_string` only — nothing here
//! ever writes, renames, or deletes anything under herdr's directories. A
//! missing or unreadable file simply reports `None` (the importer treats
//! that as a flat import from whatever exists) — never an error.

use serde::Serialize;
use std::fs;
use std::path::PathBuf;

/// herdr's session file's contents; `None` = absent or unreadable (the
/// importer treats that as "flat import from whatever exists").
#[derive(Serialize)]
pub struct HerdrImportSources {
    pub session: Option<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// herdr's data directory, best-effort per platform (the convention note in
/// the module header — the Mac path mirrors cmux's confirmed layout; the
/// others are the conventional locations for it).
fn herdr_data_dir(home: &std::path::Path) -> PathBuf {
    if cfg!(target_os = "macos") {
        home.join("Library")
            .join("Application Support")
            .join("herdr")
    } else if cfg!(target_os = "windows") {
        home.join("AppData").join("Roaming").join("herdr")
    } else {
        home.join(".config").join("herdr")
    }
}

/// Pick the LIVE herdr session store out of a directory LISTING: exactly
/// `session.json` when present (the live store), otherwise the
/// alphabetically first `session*.json` that is not a backup
/// (`previous`/`backup` in the name). Deterministic, NO I/O — the caller
/// owns the listing and the read.
fn pick_session_store(names: &[&str]) -> Option<String> {
    let mut candidates: Vec<&str> = names
        .iter()
        .copied()
        .filter(|n| n.starts_with("session") && n.ends_with(".json"))
        .filter(|n| !n.contains("previous") && !n.contains("backup"))
        .collect();
    candidates.sort();
    candidates
        .iter()
        .find(|n| **n == "session.json")
        .or_else(|| candidates.first())
        .map(|n| (*n).to_string())
}

/// List herdr's data directory and run the pure picker over it.
fn pick_session_file(dir: &std::path::Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let names: Vec<String> = entries
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    let borrowed: Vec<&str> = names.iter().map(String::as_str).collect();
    pick_session_store(&borrowed).map(|name| dir.join(name))
}

/// The Tauri command: hand over herdr's session file's content (read-only).
#[tauri::command]
pub fn read_herdr_import_sources() -> HerdrImportSources {
    match home_dir() {
        None => HerdrImportSources { session: None },
        Some(home) => HerdrImportSources {
            session: pick_session_file(&herdr_data_dir(&home))
                .and_then(|p| fs::read_to_string(p).ok()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // T-B1 (pick order: the live store's exact name wins over any other
    // session file, whatever the alphabetical order says):
    #[test]
    fn session_json_wins_over_other_session_files() {
        assert_eq!(
            pick_session_store(&["session-2.json", "session.json"]),
            Some("session.json".to_string())
        );
        // …and without the live name, the alphabetically first candidate.
        assert_eq!(
            pick_session_store(&["session-b.json", "session-a.json"]),
            Some("session-a.json".to_string())
        );
    }

    // T-B2 (backup skip: backups never become the live store):
    #[test]
    fn backups_are_skipped() {
        assert_eq!(
            pick_session_store(&["session-previous.json", "session.json"]),
            Some("session.json".to_string())
        );
        assert_eq!(
            pick_session_store(&["session-backup-2026.json", "session-2.json"]),
            Some("session-2.json".to_string())
        );
        // ONLY backups → nothing to pick.
        assert_eq!(pick_session_store(&["session-previous.json"]), None);
    }

    // T-B3 (foreign names and an empty listing → None — the flat-import
    // path, never an error):
    #[test]
    fn foreign_names_and_an_empty_listing_yield_none() {
        assert_eq!(pick_session_store(&[]), None);
        assert_eq!(pick_session_store(&["readme.txt", "settings.json", "session.bak"]), None);
        assert_eq!(pick_session_store(&["session.json.bak"]), None);
        assert_eq!(pick_session_store(&["session.yaml"]), None);
    }
}
