// whatsNew — the after-update "What's new" modal core (#170).
//
// Deep module: the modal's decision logic and its content live here, pure
// and unit-tested; the shell glue (WorkspaceShell) owns the persistence
// (localStorage last-seen version) and the rendering (WhatsNewDialog).
//
// Trigger contract (issue #170): when umux updates and relaunches, the modal
// shows ONCE, then never again for that version. The version the user last
// saw is stored by the shell after the modal closes; first runs (nothing
// stored) are not updates and stay quiet — the card never introduces itself
// to brand-new users.
//
// Content: a hardcoded per-version notes map, updated with each release the
// way the version bump is. CONTRACT (PO, 2026-12-28): every version ships
// notes; a release without notes is a HITL fail — each version's
// carve/dispatch/plan must include its RELEASE_NOTES entry here, bumped in
// the same change as the version itself. Chosen over a GitHub fetch
// deliberately (PO round): it works offline, honors the zero-cost policy,
// and adds no network error surface to the boot path. A version without an
// entry (dev builds, a forgotten notes row) skips the modal entirely — never
// an empty card.

// The clickable links the card carries (issue #170): the project site, the
// GitHub repo, and the changelog (GitHub Releases — the same feed the
// updater reads, so it is always in sync with what was just installed).
export const WHATS_NEW_LINKS = {
  website: 'https://umux.pages.dev',
  github: 'https://github.com/CrystalPlatforms/umux',
  changelog: 'https://github.com/CrystalPlatforms/umux/releases',
} as const

// The localStorage key the shell stores the last-seen version under. One
// definition here so the glue and the tests can never drift apart.
export const WHATS_NEW_STORAGE_KEY = 'umux:lastSeenVersion'

// One row per released version that shipped (or ships) the card. Bullets are
// user-facing — what changed for THEM, not issue numbers.
const RELEASE_NOTES: Record<string, string[]> = {
  '2.0.3': [
    'macOS: fixed the livebar (menu-bar status item) — the icon no longer disappears and its popover reliably opens and updates again.',
  ],
  '2.0.4': [
    'Links printed in the terminal are now clickable — hover a URL from any tool and click to open it in your browser (#169).',
    'After each update umux now greets you with a What\'s new card like this one, with quick links to the website, GitHub and the changelog (#170).',
  ],
  '2.2.0': [
    'Command palette: press Ctrl+Shift+P (Cmd+Shift+P on macOS) to search and run any action from one place (#58).',
    'Shortcuts are now rebindable in Settings → Shortcuts, with a reset to defaults whenever you want them back (#59).',
  ],
  '2.3.0': [
    'Menus on every platform: macOS gains a native menu bar (File / Edit / View / Help) and Windows/Linux get a ☰ menu beside the sidebar header — every app action is reachable from them, with shortcut lines that follow your Settings → Shortcuts rebindings live (#82, #83, #84).',
    'Pinned tabs, rebuilt: the pin replaces the close button and a pinned tab cannot be closed until you unpin it — the context menu and batch Close/Sleep included — and pinned tabs always stay at the front, through drags and restarts (#102, #103, #104).',
  ],
}

export interface WhatsNewCheck {
  // Whether the shell should render the card at all.
  show: boolean
  // The version the notes describe — always the CURRENT app version (the one
  // the user just landed on), never the last-seen one.
  version: string
  // The current version's notes, or null when the version has no entry
  // (which also forces show: false — an empty card is never rendered).
  notes: string[] | null
}

export function checkWhatsNew(current: string, lastSeen: string | null): WhatsNewCheck {
  const notes = RELEASE_NOTES[current] ?? null
  if (notes == null) return { show: false, version: current, notes: null }
  // Show once per version: any stored version other than the current one is
  // an update (a downgrade included — the app changed either way). NO stored
  // version is also "changed" — that is the migration case (every user
  // upgrading from before the card existed has no stored version; for them
  // this IS the update that introduces it), and a fresh install greets once
  // too, doubling as a welcome card. Only a MATCHING stored version stays
  // quiet: seen is seen. Versions without notes never greet at all.
  const isUpdate = lastSeen !== current
  return { show: isUpdate, version: current, notes }
}
