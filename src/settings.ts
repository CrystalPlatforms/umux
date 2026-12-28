// settings — pure types + defaults for the feature toggles (v0.2 Phase 3 / #27).
//
// The persisted form lives in the Rust SettingsStore (settings.json); this
// module only mirrors the wire shape so the frontend and backend agree
// byte-for-byte (camelCase keys). Defaults match the Rust `Settings::default`:
// notifications on, agent status on, session restore on, ports tooltip on
// (#43). Analytics is ALWAYS ON with no flag anywhere (quickupdate
// 2026-09-12, Adam — the old analyticsEnabled kill switch is gone; a stale
// `analyticsEnabled` key in an old settings.json is ignored by both sides).

import {
  DEFAULT_BINDINGS,
  SHORTCUT_ACTIONS,
  findBindingConflict,
  isValidChord,
  shortcutActionKey,
  type ActionId,
} from './actionRegistry'

export type Settings = {
  notificationsEnabled: boolean
  agentStatusEnabled: boolean
  sessionRestoreEnabled: boolean
  portsTooltipEnabled: boolean
  // #60: written by `umux config set default-launch-mode`; the v1.7.0 TUI
  // launcher reads it. Carried through here so an app save never erases a
  // CLI-written value. Defaults to "gui" (Rust Settings::default).
  defaultLaunchMode: string
  // #80 (v1.6.0): shows the git-branch labels on tab rows. ON by default —
  // OFF blanks them display-only; the branch refresh keeps running.
  showTabBranch: boolean
  // #81 (v1.6.0): one folder line per tab (agent chip + folder) on each
  // workspace row in the sidebar. Default off = rows look exactly as before.
  showTabFolders: boolean
  // #77 (v1.6.0): the default shell every newly opened LOCAL tab spawns
  // through. null = "Auto" — the backend fallback chain untouched (today's
  // behavior). A non-empty string is a shell path / custom command, passed
  // to pty_open verbatim. SSH tabs never read it.
  defaultShell: string | null
  // Quickupdate 2026-09-12: the sidebar's dragged width in px, persisted so
  // a resize survives restart. null = the CSS default; the shell clamps the
  // applied value to its own min/max at render time (a width dragged in a
  // larger window must not eat a smaller one).
  sidebarWidth: number | null
  // #86 (v1.7.0): the umux Storestation block. daemonEnabled = the daemon
  // toggle, default OFF — Storestation is opt-in and OFF behaves exactly
  // like the pre-Storestation app. Additive: a pre-#86 settings.json (or a
  // hand-trimmed one) loads with the daemon off. autostartEnabled (#89,
  // v1.7.0 phase 7) = the second toggle, default OFF — the OS starts the
  // daemon headless at login; the setting only REMEMBERS the choice (the
  // mechanism itself is installed/removed by the dedicated invoke).
  storestation: { daemonEnabled: boolean; autostartEnabled: boolean }
  // #146 (v2.0.0): the Agents View placement (#135) — "off" (default: the
  // sidebar renders exactly as before) / "docked" (a split at the bottom of
  // the Local view) / "separate" (a full switcher tab). Junk coerces to
  // "off" (enum whitelist, mirrored by the Rust settings_store).
  agentsViewPlacement: 'off' | 'docked' | 'separate'
  // #146: the docked split's persisted height in px — the sidebarWidth
  // precedent (null = the CSS default; the shell clamps at render time; the
  // Rust side stores u32, so this must be a whole number before saving).
  agentsViewSplitHeight: number | null
  // #146: the sidebar view switcher's three renameable labels (#130).
  // Defaults "Local"/"Agents"/"SSH"; a blank field falls back to ITS default
  // only (per-label).
  switcherLabels: { local: string; agents: string; ssh: string }
  // #146: the umux Livebar block. enabled = the tray/menu-bar icon gate,
  // default ON — the recorded PO exception to off-by-default. segments = the
  // ordered segment config: one list drives the panel rows, the tray menu
  // labels and the Settings preview (plan decision 8).
  livebar: { enabled: boolean; segments: string[] }
  // #139 (v2.1.0): the global accent color — 'default' (the stylesheet's
  // blue, the Rust store's None) or a STRICT lowercase #rrggbb every accent
  // surface follows. Junk on the wire coerces to 'default' on LOAD
  // (coerceSettings, mirroring the Rust junk-tolerant deserialize); SET is
  // strict (applySettingByKey's 'accent' case, the CLI's twin). The root
  // variables land through src/accent.ts.
  accent: 'default' | string
  // #166 (v2.1.0 PO round 3): the Background setting — the SAME value model
  // as accent, INDEPENDENT of it (accent colors elements, bg tints the big
  // surfaces): 'default' (today's dark look, the Rust store's None) or a
  // STRICT lowercase #rrggbb the surface family blends toward (src/appBg.ts,
  // the accent.ts pattern). Junk coerces to 'default' on LOAD; SET is strict
  // (applySettingByKey's 'bg' case, the CLI's twin). Separate persistence:
  // picking one never touches the other.
  bg: 'default' | string
  // #172/#174 (v2.2.0): the keyboard rebinding map — action id -> canonical
  // chord (the wire shape is one JSON object under `shortcuts`, the SAME
  // key on both sides). Default {} = every action on its registry default,
  // so every pre-v2.2.0 settings.json loads unchanged. LOAD is
  // junk-tolerant PER ENTRY (coerceShortcuts mirrors the Rust
  // coerce_shortcuts_value): an unknown id or a chord failing the grammar
  // is dropped ALONE — one bad entry never poisons the map. SET is strict
  // (applySettingByKey's shortcut-* case, the CLI's twin, conflicts
  // included). The action list, the defaults and the chord grammar are the
  // shared contract pinned by src/actionRegistry.ts.
  shortcuts: Record<string, string>
}

// The Livebar's 9-segment pool (plan decision 5) — the same names the Rust
// settings_store carries; the segment config filters to these, order
// preserved, deduped.
export const LIVEBAR_SEGMENTS: ReadonlyArray<string> = [
  'agent-status',
  'workspace',
  'folder',
  'tab',
  'agent-type',
  'git-branch',
  'worktree',
  'time-running',
  'unread',
]

// The default row: Agent Status | Workspace | Folder.
const DEFAULT_LIVEBAR_SEGMENTS = ['agent-status', 'workspace', 'folder']

// The switcher labels' defaults (#130).
const DEFAULT_SWITCHER_LABELS = { local: 'Local', agents: 'Agents', ssh: 'SSH' }

/// The strict lowercase `#rrggbb` test — the ONLY accepted `accent` value
/// shape, on both the load and the set path. The TS twin of the Rust
/// settings_store's `is_strict_accent_hex` (7 chars, `#`, six LOWERCASE hex
/// digits — an uppercase file falls back to the default blue, never to a
/// broken accent).
export function isStrictAccentHex(value: string): boolean {
  return /^#[0-9a-f]{6}$/.test(value)
}

/// The Livebar segment coercion shared by coerceSettings (load) — a list is
/// filtered to the known 9 with first-occurrence order kept and duplicates
/// dropped; an empty result (all junk, or `[]` — the header-less row needs
/// at least one segment) and any non-array fall back to the default three.
export function coerceLivebarSegments(raw: unknown): string[] {
  const out: string[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== 'string' || !LIVEBAR_SEGMENTS.includes(item)) continue
      if (out.includes(item)) continue
      out.push(item)
    }
  }
  return out.length > 0 ? out : [...DEFAULT_LIVEBAR_SEGMENTS]
}

/// Junk-tolerant LOAD of the `shortcuts` map (#174, v2.2.0) — the TS twin
/// of the Rust settings_store's `coerce_shortcuts_value`: only known
/// action ids whose chord passes the shared grammar survive; everything
/// else (an unknown id, a malformed or non-string chord) is dropped ALONE
/// — the other entries and the rest of the file always survive. Absent /
/// empty / non-object = {} = every action on its registry default.
export function coerceShortcuts(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (raw != null && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, chord] of Object.entries(raw as Record<string, unknown>)) {
      if (!(SHORTCUT_ACTIONS as ReadonlyArray<string>).includes(id)) continue
      if (typeof chord === 'string' && isValidChord(chord)) out[id] = chord
    }
  }
  return out
}

export const defaultSettings: Settings = {
  notificationsEnabled: true,
  agentStatusEnabled: true,
  sessionRestoreEnabled: true,
  portsTooltipEnabled: true,
  defaultLaunchMode: 'gui',
  showTabBranch: true,
  showTabFolders: false,
  defaultShell: null,
  sidebarWidth: null,
  storestation: { daemonEnabled: false, autostartEnabled: false },
  agentsViewPlacement: 'off',
  agentsViewSplitHeight: null,
  switcherLabels: { ...DEFAULT_SWITCHER_LABELS },
  livebar: { enabled: true, segments: [...DEFAULT_LIVEBAR_SEGMENTS] },
  accent: 'default',
  bg: 'default',
  shortcuts: {},
}

/// Coerce an unknown invoke payload into a complete Settings object: missing
/// keys fall back to the defaults, so a partial/hand-edited settings.json can
/// never introduce `undefined` into the toggle state.
export function coerceSettings(raw: unknown): Settings {
  const r = (raw ?? {}) as Partial<Settings>
  return {
    notificationsEnabled: r.notificationsEnabled ?? defaultSettings.notificationsEnabled,
    agentStatusEnabled: r.agentStatusEnabled ?? defaultSettings.agentStatusEnabled,
    sessionRestoreEnabled: r.sessionRestoreEnabled ?? defaultSettings.sessionRestoreEnabled,
    portsTooltipEnabled: r.portsTooltipEnabled ?? defaultSettings.portsTooltipEnabled,
    defaultLaunchMode: r.defaultLaunchMode ?? defaultSettings.defaultLaunchMode,
    showTabBranch: r.showTabBranch ?? defaultSettings.showTabBranch,
    showTabFolders: r.showTabFolders ?? defaultSettings.showTabFolders,
    // #77: null is a MEANINGFUL value here (Auto), so the usual `?? default`
    // pattern would erase an explicit Auto on reload — coerce by shape
    // instead: a non-blank string survives, everything else is Auto.
    defaultShell:
      typeof r.defaultShell === 'string' && r.defaultShell.trim() !== ''
        ? r.defaultShell
        : null,
    // Quickupdate 2026-09-12: same shape coercion as defaultShell — only a
    // positive number is a width; junk (or a legacy file without the key)
    // falls back to null = the CSS default. Rounded to whole px (2026-09-16):
    // the backend's u32 field rejects floats, and a fractional payload would
    // fail the entire save_settings write.
    sidebarWidth:
      typeof r.sidebarWidth === 'number' && Number.isFinite(r.sidebarWidth) && r.sidebarWidth > 0
        ? Math.round(r.sidebarWidth)
        : null,
    // #86: coerce by shape — the block itself OR just the flag may be
    // missing (a pre-#86 file); anything else defaults to OFF. The phase-7
    // (#89) autostart flag coerces the same way (a pre-#89 file loads with
    // autostart off).
    storestation: {
      daemonEnabled: r.storestation?.daemonEnabled === true,
      autostartEnabled: r.storestation?.autostartEnabled === true,
    },
    // #146: the Agents View placement — only the three known values survive;
    // junk (or a legacy file without the key) is "off", today's sidebar.
    agentsViewPlacement:
      r.agentsViewPlacement === 'docked' || r.agentsViewPlacement === 'separate'
        ? r.agentsViewPlacement
        : 'off',
    // #146: the split height — the sidebarWidth coercion verbatim (positive
    // finite number rounded to whole px; the Rust u32 rejects floats).
    agentsViewSplitHeight:
      typeof r.agentsViewSplitHeight === 'number' &&
      Number.isFinite(r.agentsViewSplitHeight) &&
      r.agentsViewSplitHeight > 0
        ? Math.round(r.agentsViewSplitHeight)
        : null,
    // #146: labels coerce per-label — a non-blank string survives, a blank
    // (or junk) field falls back to ITS default while the others keep their
    // saved names.
    switcherLabels: {
      local:
        typeof r.switcherLabels?.local === 'string' && r.switcherLabels.local.trim() !== ''
          ? r.switcherLabels.local
          : defaultSettings.switcherLabels.local,
      agents:
        typeof r.switcherLabels?.agents === 'string' && r.switcherLabels.agents.trim() !== ''
          ? r.switcherLabels.agents
          : defaultSettings.switcherLabels.agents,
      ssh:
        typeof r.switcherLabels?.ssh === 'string' && r.switcherLabels.ssh.trim() !== ''
          ? r.switcherLabels.ssh
          : defaultSettings.switcherLabels.ssh,
    },
    // #146: the Livebar block — the gate defaults ON (the recorded PO
    // exception): only an explicit false turns it off, so a pre-v2.0.0 file
    // (no key at all) loads with the tray present, matching the Rust
    // per-field serde default. The segment list goes through the shared
    // pool coercion.
    livebar: {
      enabled: r.livebar?.enabled !== false,
      segments: coerceLivebarSegments(r.livebar?.segments),
    },
    // #139 (v2.1.0): junk-tolerant load — only a strict lowercase #rrggbb
    // survives; a non-string, a null, `default` itself or ANY junk (an
    // uppercase hex, a shorthand, garbage) loads as 'default' (the
    // stylesheet's blue), mirroring the Rust deserialize. One junk field
    // never resets every setting — the sidebarWidth lesson.
    accent:
      typeof r.accent === 'string' && isStrictAccentHex(r.accent)
        ? r.accent
        : 'default',
    // #166 (v2.1.0 PO round 3): the bg field's junk-tolerant load — the
    // accent coercion verbatim (only a strict lowercase #rrggbb survives;
    // everything else loads as 'default', the stylesheet's own surfaces).
    // INDEPENDENT of accent: a junk bg never disturbs a saved accent and
    // vice versa.
    bg: typeof r.bg === 'string' && isStrictAccentHex(r.bg) ? r.bg : 'default',
    // #174 (v2.2.0): the bindings map — junk-tolerant PER ENTRY (see
    // coerceShortcuts): a hand-edited settings.json with one malformed
    // chord loses that entry alone, the rest and every other setting
    // survive; a pre-v2.2.0 file (no key) loads {} = all defaults.
    shortcuts: coerceShortcuts(r.shortcuts),
  }
}

// --- CLI-facing settings surface (#127, v1.8.0 phase 5a) ---------------------
//
// One mapping between the CLI's kebab-case keys and the Settings fields, so
// `umux settings set` and the UI toggle CANNOT diverge: both go through
// applySettingByKey (the gateway op turns its patch into the SAME
// applySettings call a click uses). The daemon-domain switches (Storestation
// enable/autostart, Core, Core Session) are NOT here on purpose — they are
// daemon-owned state served by the existing `storestation`/`core`/
// `core-session` commands, and a settings key would suggest the app owned
// them.

/// The app-domain keys the CLI surface covers, kebab-case.
export const SETTING_KEYS: ReadonlyArray<string> = [
  'notifications-enabled',
  'agent-status-enabled',
  'session-restore-enabled',
  'ports-tooltip-enabled',
  'default-launch-mode',
  'show-tab-branch',
  'show-tab-folders',
  'default-shell',
  'sidebar-width',
  // #146 (v2.0.0): agents view, switcher labels, livebar.
  'agents-view-placement',
  'agents-view-split-height',
  'switcher-label-local',
  'switcher-label-agents',
  'switcher-label-ssh',
  'livebar-enabled',
  'livebar-segments',
  // #139 (v2.1.0): the accent key joins the CLI/app mapping (one mapping —
  // the v1.8.0 rule); the Rust CLI defines the same contract.
  'accent',
  // #166 (v2.1.0 PO round 3): the Background key — the accent contract
  // verbatim against its own independent field.
  'bg',
  // #174 (v2.2.0): the rebinding keys `shortcut-<id>`, one per registry
  // action — the Rust CLI's help prints the same list in the same order
  // (SHORTCUT_ACTIONS' store order), the one-mapping rule at map scale.
  ...SHORTCUT_ACTIONS.map(shortcutActionKey),
]

export type SettingError = {
  code: string
  message: string
  next: string[]
}

export type SettingPatchOutcome =
  | { ok: true; patch: Partial<Settings>; value: string }
  | { ok: false; error: SettingError }

const strictBool = (value: string): boolean | null =>
  value === 'true' ? true : value === 'false' ? false : null

/// Validate + coerce one `settings set` (the UI toggle's twin). The error
/// codes mirror the CLI catalog: an unknown key is settingNotFound, a bad
/// value is badParams. `current` feeds the nested blocks (the switcher
/// labels, the livebar): the patch must carry the WHOLE block — applySettings
/// merges patches shallowly — so a one-label change rebuilds the block from
/// the current values (defaulting to `defaultSettings`, which is what the
/// offline CLI and the tests pass).
export function applySettingByKey(
  key: string,
  value: string,
  current: Settings = defaultSettings,
): SettingPatchOutcome {
  const badValue = (message: string): SettingPatchOutcome => ({
    ok: false,
    error: { code: 'badParams', message, next: [] },
  })
  // #174 (v2.2.0): `shortcut-<id>` — the rebinding keys, the shortcut
  // editor's twin (plan decision 5). Strict on SET, the accent case's
  // value model extended with the conflict rule — the Rust CLI's
  // settings_set shortcut arm, mirrored message for message: "default"
  // clears the override, a valid chord shape persists (only after the
  // conflict check passes), junk is refused naming the valid families, an
  // unknown action id is refused naming the known ids, and a chord
  // another action already binds is refused naming that action. The patch
  // carries the WHOLE shortcuts map (applySettings merges shallowly),
  // rebuilt from `current` so the other overrides keep their saved chords.
  if (key.startsWith('shortcut-')) {
    const action = key.slice('shortcut-'.length)
    if (!(SHORTCUT_ACTIONS as ReadonlyArray<string>).includes(action)) {
      return {
        ok: false,
        error: {
          code: 'settingNotFound',
          message: `unknown shortcut action "${action}" — known actions: ${SHORTCUT_ACTIONS.join(', ')}`,
          next: [],
        },
      }
    }
    const trimmed = value.trim()
    if (trimmed === 'default') {
      const next: Record<string, string> = { ...current.shortcuts }
      delete next[action]
      return { ok: true, patch: { shortcuts: next }, value: 'default' }
    }
    if (isValidChord(trimmed)) {
      const conflict = findBindingConflict(trimmed, current.shortcuts, action as ActionId)
      if (conflict != null) {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: `"${trimmed}" is already bound to ${conflict} — pick a free chord or set ${conflict} back to default first`,
            next: [],
          },
        }
      }
      return {
        ok: true,
        patch: { shortcuts: { ...current.shortcuts, [action]: trimmed } },
        value: trimmed,
      }
    }
    return badValue(
      `invalid shortcut "${value}" for ${action} — use "default" or a chord of the form Ctrl+Shift+<letter>, Ctrl+Shift+<digit>, Ctrl+Shift+<ArrowKey> (Meta+, is the open-settings slot)`,
    )
  }
  switch (key) {
    case 'notifications-enabled':
    case 'agent-status-enabled':
    case 'session-restore-enabled':
    case 'ports-tooltip-enabled': {
      const flag = strictBool(value)
      if (flag == null) {
        return badValue(`invalid value "${value}" for a boolean setting — use true or false`)
      }
      const camel = {
        'notifications-enabled': 'notificationsEnabled',
        'agent-status-enabled': 'agentStatusEnabled',
        'session-restore-enabled': 'sessionRestoreEnabled',
        'ports-tooltip-enabled': 'portsTooltipEnabled',
      }[key] as keyof Settings
      return { ok: true, patch: { [camel]: flag } as Partial<Settings>, value }
    }
    case 'default-launch-mode': {
      if (value !== 'gui' && value !== 'tui') {
        return badValue(`invalid launch mode "${value}" — use gui or tui`)
      }
      return { ok: true, patch: { defaultLaunchMode: value }, value }
    }
    case 'show-tab-branch':
    case 'show-tab-folders': {
      const flag = strictBool(value)
      if (flag == null) {
        return badValue(`invalid value "${value}" for a boolean setting — use true or false`)
      }
      return key === 'show-tab-branch'
        ? { ok: true, patch: { showTabBranch: flag }, value }
        : { ok: true, patch: { showTabFolders: flag }, value }
    }
    case 'default-shell': {
      // "auto" (case-insensitive) clears back to the fallback chain; any
      // non-blank string is a shell path / custom command, verbatim.
      const trimmed = value.trim()
      if (trimmed.toLowerCase() === 'auto') {
        return { ok: true, patch: { defaultShell: null }, value: 'auto' }
      }
      if (trimmed === '') {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: 'default-shell needs a shell path/command, or "auto"',
            next: [],
          },
        }
      }
      return { ok: true, patch: { defaultShell: trimmed }, value: trimmed }
    }
    case 'sidebar-width': {
      // "auto" (case-insensitive) clears back to the CSS default, mirroring
      // the CLI's offline writer.
      if (value.trim().toLowerCase() === 'auto') {
        return { ok: true, patch: { sidebarWidth: null }, value: 'auto' }
      }
      const n = Number(value)
      if (!Number.isInteger(n) || n <= 0) {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: `invalid value "${value}" for sidebar-width — a whole number of pixels`,
            next: [],
          },
        }
      }
      return { ok: true, patch: { sidebarWidth: n }, value: String(n) }
    }
    // #146 (v2.0.0): the same contracts the Rust CLI's settings_set carries —
    // strict on SET (junk refused, valid values named); the junk-tolerant
    // coercion is the LOAD path's (coerceSettings) job.
    case 'agents-view-placement': {
      if (value !== 'off' && value !== 'docked' && value !== 'separate') {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: `invalid agents view placement "${value}" — use off, docked or separate`,
            next: [],
          },
        }
      }
      return { ok: true, patch: { agentsViewPlacement: value }, value }
    }
    case 'agents-view-split-height': {
      // "auto" clears back to the CSS default — the sidebar-width contract.
      if (value.trim().toLowerCase() === 'auto') {
        return { ok: true, patch: { agentsViewSplitHeight: null }, value: 'auto' }
      }
      const n = Number(value)
      if (!Number.isInteger(n) || n <= 0) {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: `invalid value "${value}" for agents-view-split-height — a whole number of pixels`,
            next: [],
          },
        }
      }
      return { ok: true, patch: { agentsViewSplitHeight: n }, value: String(n) }
    }
    case 'switcher-label-local':
    case 'switcher-label-agents':
    case 'switcher-label-ssh': {
      // A label is any non-blank text; the patch carries the WHOLE
      // switcherLabels block (applySettings merges shallowly), rebuilt from
      // `current` so the other two labels keep their saved names.
      const label = value.trim()
      if (label === '') {
        return {
          ok: false,
          error: { code: 'badParams', message: `${key} needs a non-blank label`, next: [] },
        }
      }
      const field =
        key === 'switcher-label-local' ? 'local' : key === 'switcher-label-agents' ? 'agents' : 'ssh'
      return {
        ok: true,
        patch: { switcherLabels: { ...current.switcherLabels, [field]: label } },
        value: label,
      }
    }
    case 'livebar-enabled': {
      const flag = strictBool(value)
      if (flag == null) {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: `invalid value "${value}" for a boolean setting — use true or false`,
            next: [],
          },
        }
      }
      return { ok: true, patch: { livebar: { ...current.livebar, enabled: flag } }, value }
    }
    case 'livebar-segments': {
      // A comma-joined list from the 9-segment pool: entries trimmed,
      // unknown refused (the Settings configurator refuses them too),
      // duplicates dropped keeping first-occurrence order; at least one
      // must survive (the header-less row needs one).
      const seen: string[] = []
      for (const entry of value.split(',')) {
        const s = entry.trim()
        if (s === '') continue
        if (!LIVEBAR_SEGMENTS.includes(s)) {
          return {
            ok: false,
            error: {
              code: 'badParams',
              message: `unknown livebar segment "${s}" — use: ${LIVEBAR_SEGMENTS.join(', ')}`,
              next: [],
            },
          }
        }
        if (!seen.includes(s)) seen.push(s)
      }
      if (seen.length === 0) {
        return {
          ok: false,
          error: {
            code: 'badParams',
            message: `livebar-segments needs at least one segment — use: ${LIVEBAR_SEGMENTS.join(', ')}`,
            next: [],
          },
        }
      }
      return {
        ok: true,
        patch: { livebar: { ...current.livebar, segments: seen } },
        value: seen.join(','),
      }
    }
    // #139 (v2.1.0): strict on SET — 'default' clears back to the
    // stylesheet's blue, otherwise only a strict lowercase #rrggbb
    // persists; junk is refused naming the two valid shapes. (The
    // junk-tolerant coercion to 'default' is the LOAD path's job —
    // coerceSettings — exactly the Rust settings_store's split.)
    case 'accent': {
      const trimmed = value.trim()
      if (trimmed === 'default') {
        return { ok: true, patch: { accent: 'default' }, value: 'default' }
      }
      if (isStrictAccentHex(trimmed)) {
        return { ok: true, patch: { accent: trimmed }, value: trimmed }
      }
      return {
        ok: false,
        error: {
          code: 'badParams',
          message: `invalid accent "${value}" — use default or #rrggbb`,
          next: [],
        },
      }
    }
    // #166 (v2.1.0 PO round 3): strict on SET — the accent case verbatim
    // against the INDEPENDENT bg field: 'default' clears back to the
    // stylesheet's own surfaces, otherwise only a strict lowercase #rrggbb
    // persists; junk is refused naming the two valid shapes. (The
    // junk-tolerant coercion to 'default' is the LOAD path's job —
    // coerceSettings — exactly the Rust settings_store's split.)
    case 'bg': {
      const trimmed = value.trim()
      if (trimmed === 'default') {
        return { ok: true, patch: { bg: 'default' }, value: 'default' }
      }
      if (isStrictAccentHex(trimmed)) {
        return { ok: true, patch: { bg: trimmed }, value: trimmed }
      }
      return {
        ok: false,
        error: {
          code: 'badParams',
          message: `invalid bg "${value}" — use default or #rrggbb`,
          next: [],
        },
      }
    }
    default:
      return {
        ok: false,
        error: {
          code: 'settingNotFound',
          message: `unknown setting "${key}"`,
          next: [`settings: ${SETTING_KEYS.join(', ')}`],
        },
      }
  }
}

/// Read one key for `settings get` — the stringified value the CLI prints,
/// or null for an unknown key (the caller answers settingNotFound).
export function readSettingByKey(settings: Settings, key: string): string | null {
  // #174 (v2.2.0): `shortcut-<id>` — the EFFECTIVE chord: the saved
  // override, else the action's registry default (the AC's "the effective
  // chord (default or override)"). An unknown action id falls through to
  // null (the caller answers settingNotFound) — the Rust CLI's shape.
  if (key.startsWith('shortcut-')) {
    const action = key.slice('shortcut-'.length)
    if (!(SHORTCUT_ACTIONS as ReadonlyArray<string>).includes(action)) return null
    const chord = settings.shortcuts[action]
    if (typeof chord === 'string' && isValidChord(chord)) return chord
    return DEFAULT_BINDINGS[action as ActionId] ?? 'default'
  }
  switch (key) {
    case 'notifications-enabled':
      return String(settings.notificationsEnabled)
    case 'agent-status-enabled':
      return String(settings.agentStatusEnabled)
    case 'session-restore-enabled':
      return String(settings.sessionRestoreEnabled)
    case 'ports-tooltip-enabled':
      return String(settings.portsTooltipEnabled)
    case 'default-launch-mode':
      return settings.defaultLaunchMode
    case 'show-tab-branch':
      return String(settings.showTabBranch)
    case 'show-tab-folders':
      return String(settings.showTabFolders)
    case 'default-shell':
      return settings.defaultShell ?? 'auto'
    case 'sidebar-width':
      return settings.sidebarWidth == null ? 'auto' : String(settings.sidebarWidth)
    case 'agents-view-placement':
      return settings.agentsViewPlacement
    case 'agents-view-split-height':
      return settings.agentsViewSplitHeight == null
        ? 'auto'
        : String(settings.agentsViewSplitHeight)
    case 'switcher-label-local':
      return settings.switcherLabels.local
    case 'switcher-label-agents':
      return settings.switcherLabels.agents
    case 'switcher-label-ssh':
      return settings.switcherLabels.ssh
    case 'livebar-enabled':
      return String(settings.livebar.enabled)
    case 'livebar-segments':
      return settings.livebar.segments.join(',')
    case 'accent':
      return settings.accent
    case 'bg':
      return settings.bg
    default:
      return null
  }
}

/// Every app-domain key with its current value — the `settings get` (no key)
/// document.
export function readAllSettings(settings: Settings): Record<string, string> {
  return Object.fromEntries(SETTING_KEYS.map((k) => [k, readSettingByKey(settings, k) ?? '']))
}
