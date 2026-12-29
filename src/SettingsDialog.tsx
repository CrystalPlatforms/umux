// SettingsDialog — the feature-toggle screen (v0.2 Phase 3 / #27).
//
// Presentational modal: it owns no Tauri calls and no app state. The
// settings object and the invoke('save_settings') flow live in WorkspaceShell
// (UI glue, verified manually by Adam); this component is the small,
// testable surface: it renders one switch per toggle (AC1) and reports
// changes upward, where they take effect immediately (AC2/AC3).
//
// NOTE: there is deliberately NO analytics switch — analytics is ALWAYS ON
// with no flag anywhere (quickupdate 2026-09-12, Adam): the old
// `analyticsEnabled` kill switch is gone from the schema on both sides, and
// a stale key in an old settings.json is ignored.
//
// Import row (#59, HITL rework 2026-08-30): the "from cmux" item now OPENS
// the import wizard (ImportWizardDialog — scan → choose with a live preview →
// apply) instead of applying immediately; this dialog only reports the
// outcome through its status line. Hidden on Windows (v1.2.0 decision #4).
//
// Accessibility: each switch is a real <button role="switch"> with
// aria-checked mirroring the state, so assistive tech announces it as a
// toggle. Escape and the header X close the dialog.
//
// Storestation sub-view (2026-10-02 rework, Adam): the two Storestation
// switches and the live status moved OUT of the main settings page into a
// dedicated view, reached through one full-width "umux Storestation" entry
// button. The view's own Back button and Escape both return to the main
// page first — one dismissal reflex per level.
//
// Core sub-view (v1.7.5 phase 2, #94): same pattern, one level deeper in
// the story — "Core (Always-On device)". The switch does NOT live in
// settings.json: the daemon owns the Core flag (it must survive restarts
// with every window closed), so this dialog only MIRRORS the daemon's
// reported state and reports toggles upward. The instruction string and
// the toggle error render in the view — nothing is ever silent.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
// #100: Tabler icons replace the hand-rolled inline SVGs (named imports,
// tree-shaken; sizes stay with the per-context CSS rules).
import { IconX } from '@tabler/icons-react'
// v2.1.0 UX polish: mount-through-exit for the dialog's dropdowns and the
// two nested modals (the `.is-closing` hold).
import { usePopPresence } from './popPresence'
import { COLOR_PALETTE } from './workspaces'
// #139 (v2.1.0): the accent's on-color derivation feeds the preview swatch.
import { DEFAULT_ACCENT, onAccentFor } from './accent'
// #166 (v2.1.0 PO round 3): the Background setting's derivation feeds the
// bg preview (the blended --bg-app the pick produces) and the Default
// swatch's fill (today's dark surface).
import { DEFAULT_BG_APP as DEFAULT_SURFACE, bgRootVars } from './appBg'
import { defaultSettings, LIVEBAR_SEGMENTS, applySettingByKey, type Settings } from './settings'
// The shortcut editor (v2.2.0, #176) reads the ActionRegistry: the action
// list with its groups, the chord model (display + capture), the
// `shortcut-<id>` key builder.
import {
  REGISTRY,
  chordFromKeyEvent,
  effectiveBindings,
  formatChordDisplay,
  shortcutActionKey,
  type ActionGroup,
  type ActionId,
} from './actionRegistry'
import { isMacosPlatform, isWindowsPlatform } from './importWizard'
import { downloadProgressText, type UpdateState } from './updater'
import { pickerOptions, type ShellEntry } from './shellDetector'
import {
  addLivebarSegment,
  livebarSegmentLabel,
  moveLivebarSegment,
  removeLivebarSegment,
} from './livebarConfig'
import { renderLivebarCells, type LivebarRowData } from './livebarSegments'
import {
  computeSidebarDrop,
  dropLineInList,
  type SidebarDrop,
  type SidebarRegion,
} from './dragInsertion'

// The daemon's core.session object (#114), verbatim from the status
// contract: absolute `endsAt` (unix seconds), the ended record riding for
// the daemon's lifetime. The UI only renders and drives it.
export type CoreSessionStatus = {
  active: boolean
  endsAt: number | null
  remainingSecs: number | null
  lastEndedAt: number | null
  lastEndReason: 'expired' | 'stopped' | null
}

// Unix seconds → local wall clock "HH:MM" — the end state's time (the AC's
// „sesja zakończona o HH:MM").
export function formatSessionClock(unixSecs: number): string {
  const d = new Date(unixSecs * 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

// The Agents View placements (#135, v2.0.0) — the same three values the
// settings schema carries, in picker order. "off" first: it is the default
// and the label says what it means (the sidebar unchanged).
const AGENTS_PLACEMENT_OPTIONS: Array<{
  value: Settings['agentsViewPlacement']
  label: string
}> = [
  { value: 'off', label: 'Off — sidebar unchanged' },
  { value: 'docked', label: 'Docked split in Local' },
  { value: 'separate', label: 'Separate Agents tab' },
]

// The Livebar preview's sample row (v2.0.0 / issue 154): deterministic, so
// the preview reads identically on every open — 14 minutes of "time running"
// (detectedAt 0, now 840 000 ms on the same monotonic-scale sample). The
// preview IS the panel's rendering: the same shared renderer the livebar
// page uses, called with these sample inputs.
const LIVEBAR_PREVIEW_ROW: LivebarRowData = {
  panelId: 'preview',
  status: 'working',
  agentType: 'claude',
  workspace: 'projekt',
  tab: 'Terminal',
  folder: '/home/adam/code/projekt',
  branch: 'main',
  worktree: null,
  unread: false,
  detectedAt: 0,
  now: 840_000,
}

// Seconds → a compact ticking countdown ("1h 24m 05s", "4m 05s", "45s").
export function formatSessionCountdown(secs: number): string {
  const s = Math.max(0, Math.floor(secs))
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return `${h}h ${two(m)}m ${two(sec)}s`
  if (m > 0) return `${m}m ${two(sec)}s`
  return `${sec}s`
}

// The session length grammar, the CLI's own (`<n>{s|m|h}`, bare = seconds):
// one vocabulary everywhere. Returns seconds, or null when unparseable —
// the 24 h cap itself is the daemon's refusal (it surfaces visibly).
export function parseSessionDuration(text: string): number | null {
  const match = /^(\d+)([smh]?)$/.exec(text.trim())
  if (match == null) return null
  const n = Number(match[1])
  if (n < 1) return null
  const unit = match[2] === 'm' ? 60 : match[2] === 'h' ? 3600 : 1
  return n * unit
}

// The live countdown (#114): ticks once a second, computed from the
// ABSOLUTE `endsAt` (the daemon's contract — a sleeping renderer catches
// up), never from a locally accumulated remainder. When the deadline
// passes, `onExpired` fires ONCE so the parent re-probes the daemon: the
// settled view (active=false, lastEndedAt, reason) is what renders the end
// state — the mirror, not local guessing.
function SessionCountdown({
  endsAt,
  onExpired,
}: {
  endsAt: number
  onExpired: () => void
}) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const remaining = endsAt - Date.now() / 1000
  const firedRef = useRef(false)
  useEffect(() => {
    if (remaining <= 0 && !firedRef.current) {
      firedRef.current = true
      onExpired()
    }
  }, [remaining, onExpired])
  return (
    <p className="settings-status" data-testid="core-session-countdown">
      Awake for another {formatSessionCountdown(remaining)} (until{' '}
      {formatSessionClock(endsAt)}).
    </p>
  )
}

type ToggleProps = {
  label: string
  checked: boolean
  testId: string
  onToggle: (next: boolean) => void
}

function SettingsToggle({ label, checked, testId, onToggle }: ToggleProps) {
  return (
    <div className="settings-row">
      <div className="settings-row__text">
        <span className="settings-row__label">{label}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        className={`settings-switch${checked ? ' is-on' : ''}`}
        onClick={() => onToggle(!checked)}
      >
        <span className="settings-switch__knob" />
      </button>
    </div>
  )
}

// The one-line status under the "App updates" row (issue #66). Every settled
// state reads as a human sentence; the idle state renders nothing at all.
// The installed version rides beside the settled states (#107 / story 16) —
// read through the app's own version API by the parent and passed through
// here; absent (not resolved / the API refused) the row renders exactly as
// before.
function UpdatesStatus({
  state,
  appVersion,
}: {
  state: UpdateState
  appVersion?: string
}) {
  switch (state.kind) {
    case 'idle':
      return null
    case 'checking':
      return <p className="settings-status">Checking for updates…</p>
    case 'up-to-date':
      return (
        <p className="settings-status">
          umux is up to date{appVersion != null ? ` (${appVersion})` : ''}.
        </p>
      )
    case 'no-release':
      return (
        <p className="settings-status">
          No update information published yet — new releases appear here once they
          ship an update file.
        </p>
      )
    case 'available':
      return (
        <p className="settings-status">
          umux {state.version} is available
          {appVersion != null ? ` (installed: ${appVersion})` : ''}.
        </p>
      )
    case 'downloading':
      return (
        <p className="settings-status">
          Downloading update — {downloadProgressText(state.received, state.total)}
        </p>
      )
    case 'error':
      return <p className="settings-status settings-status--error">{state.message}</p>
  }
}

export function SettingsDialog({
  settings,
  onChange,
  onClose,
  onOpenSettingsFile,
  onImportWizard,
  onHerdrWizard,
  onResetAll,
  updates,
  appVersion,
  shells = [],
  onStorestationToggle,
  onStorestationAutostartToggle,
  storestationStatus = null,
  onCoreToggle,
  coreStatus = null,
  onSessionStart,
  onSessionExtend,
  onSessionStop,
  onSessionExpiry,
  onTransferWizard,
  onExportFile,
  exportStatus = null,
  closing = false,
  initialView = 'main',
}: {
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
  onClose: () => void
  // The footnote's settings.json mention is a LINK: clicking it asks the
  // parent to open the file with the platform's default editor (the Tauri
  // invoke lives in WorkspaceShell — this component stays invoke-free).
  onOpenSettingsFile?: () => void
  // The "from cmux" menu item (#59): clicking asks the parent to OPEN the
  // import wizard (scan → choose → live preview → apply). The wizard itself
  // renders from WorkspaceShell; Apply closes BOTH dialogs, so this
  // component stays invoke-free with no outcome line of its own.
  onImportWizard?: () => void
  // The "from herdr" menu item (v2.1.0, story #65): the same contract as
  // onImportWizard, the same Windows gating (herdr's file layout is not
  // observed there — the recorded cmux precedent, one line to revert).
  onHerdrWizard?: () => void
  // Factory reset (#74): clicking asks the parent to wipe EVERY umux state
  // file and relaunch first-run clean. Presentational here — the invoke and
  // the relaunch live in WorkspaceShell. The button arms on the FIRST click
  // (its label changes) and only the SECOND click fires, so a stray press
  // can never wipe the store on its own.
  onResetAll?: () => void
  // The update row (issue #66): presentational only — the plugin flows live
  // in updater.ts and the glue in WorkspaceShell. Absent = the row is not
  // rendered at all.
  updates?: {
    state: UpdateState
    onCheck: () => void
    onInstall: () => void
  }
  // The installed app version (#107 / story 16), read through the app's own
  // version API (`getVersion`) by the parent and passed through — never a
  // hardcoded string. Rendered beside the updater status in BOTH settled
  // states (up to date / update available). Absent = the row reads exactly
  // as before.
  appVersion?: string
  // The detected-shell list (#77, v1.6.0): raw probes already ranked by the
  // pure ShellDetector (the WorkspaceShell glue runs the `list_shells`
  // invoke). Empty = only "Auto" and the custom entry are offered — no shell
  // is ever assumed to exist.
  shells?: ShellEntry[]
  // The Storestation section (#86, v1.7.0): the daemon toggle + a live
  // status line. The toggle reports UPWARD (this component stays
  // invoke-free) — the parent runs the spawn/stop flow, decides whether a
  // confirmation is needed (live sessions die on stop), and persists the
  // setting after the backend answers. Absent = the section is not rendered.
  onStorestationToggle?: (next: boolean) => void
  // The autostart toggle (#89, v1.7.0 phase 7): the second Storestation
  // control. Same upward-reporting contract as the daemon toggle — the
  // parent runs the OS install/remove (Run key / LaunchAgent / systemd
  // unit) and persists the setting. Absent = the row is not rendered.
  onStorestationAutostartToggle?: (next: boolean) => void
  // The last probed daemon status (the parent refreshes it when the dialog
  // opens and after every toggle). null = no status line yet. `gateError`
  // (#102) carries the version gate's last refusal — the error card.
  storestationStatus?: {
    enabled: boolean
    running: boolean
    version?: string
    sessions?: number
    attachedClients?: number
    gateError?: string | null
  } | null
  // The Core (Always-On device) section (#94, v1.7.5 phase 2): the toggle
  // reports UPWARD like every other control (this component stays
  // invoke-free) — the parent spawns the daemon if absent, sends core.set,
  // and only adopts the daemon's answer on success. The mirror state is
  // the DAEMON's view (enabled/held/instruction), never local UI state;
  // `error` carries a failed op so the view can surface it. Absent = the
  // section is not rendered.
  onCoreToggle?: (next: boolean) => void
  coreStatus?: {
    enabled: boolean
    held: boolean
    instruction: string | null
    session?: CoreSessionStatus | null
    error: string | null
  } | null
  // The Core Session controls (#114): start/extend/stop report UPWARD and
  // drive the SAME daemon ops the CLI uses (one source of truth). start/
  // extend take SECONDS (the dialog parses the `<n>{s|m|h}` grammar
  // locally, the daemon owns the refusals). Absent = no session UI.
  onSessionStart?: (durationSecs: number) => void
  onSessionExtend?: (durationSecs: number) => void
  onSessionStop?: () => void
  // The countdown reached the deadline: the parent re-probes the daemon,
  // whose settled view (active=false, lastEndedAt) is the end state's
  // source — the UI never declares expiry on its own.
  onSessionExpiry?: () => void
  // The Desktop↔Terminal moves (#80, REWORKED 2026-11-22): import + export
  // live in TWO dropdowns beside each other — Import ("from cmux" / "from
  // umux Terminal") and Export ("to umux Terminal" wizard / "to file (.json)"
  // written straight to Downloads). Each item reports UPWARD and the shell
  // opens the wizard or runs the export (the standalone Desktop↔Terminal row
  // is gone). Absent = the item is not rendered.
  onTransferWizard?: (direction: 'import' | 'export') => void
  onExportFile?: () => void
  // The file export's last outcome, mirrored from the parent (busy disables
  // the item so two writes never race; info shows the written path; error
  // renders in the error style). null = no line.
  exportStatus?: { kind: 'busy' | 'info' | 'error'; text: string } | null
  // The parent's popPresence exit window (v2.1.0 UX polish): true while the
  // dialog plays its `.is-closing` animation before the parent unmounts it.
  closing?: boolean
  // The menus' deep link (v2.3.0, plan F2): which sub-view the dialog opens
  // at — 'shortcuts' is the shortcut editor's menu entry. The dialog mounts
  // fresh on every open (WorkspaceShell renders it conditionally), so the
  // initializer reads the prop once per open; every default path passes
  // nothing and lands on 'main' as before.
  initialView?:
    | 'main'
    | 'storestation'
    | 'core'
    | 'core-lid-help'
    | 'reset'
    | 'livebar'
    | 'accent'
    | 'shortcuts'
}) {
  // The sub-views (2026-10-02 rework, Adam): 'main' is the regular settings
  // page; 'storestation', 'core', 'livebar', 'accent', 'shortcuts' and
  // 'reset' are the dedicated screens the entry buttons open — each
  // REPLACES the whole settings page. Local presentational state only —
  // WorkspaceShell renders this dialog conditionally, so every fresh open
  // starts on `initialView` ('main' unless a menu deep link says otherwise).
  const [view, setView] =
    useState<'main' | 'storestation' | 'core' | 'core-lid-help' | 'reset' | 'livebar' | 'accent' | 'shortcuts'>(initialView)

  // The shortcut editor (v2.2.0, #176): the action currently in CAPTURE
  // mode ("press the new shortcut…") and the last capture refusal. One
  // capture at a time; the capture input owns its keys (see the view).
  const [captureFor, setCaptureFor] = useState<ActionId | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)
  // The capture plays the popPresence in/out pair (the house mount-through-
  // exit), keyed on whether ANY capture is open.
  const capturePop = usePopPresence(captureFor != null)

  // The effective bindings the rows display (defaults + the saved
  // overrides) and the groups in registry order (Workspace → Panels →
  // Navigation → App) — the editor renders one section per group.
  const effectiveShortcuts = effectiveBindings(settings.shortcuts)
  const shortcutGroups: ActionGroup[] = []
  for (const entry of REGISTRY) {
    if (!shortcutGroups.includes(entry.group)) shortcutGroups.push(entry.group)
  }

  // The capture's key handling: the AUTOCAPTURE input is focused, so the
  // shell's global shortcut listener self-suppresses (activeTagOf INPUT)
  // and every keydown lands here — no window listener, no ordering race
  // with the shell's capture-phase handler. Escape cancels (its
  // stopPropagation keeps the dialog's own Escape handler from ALSO
  // navigating back); modifiers alone are ignored (a chord is still being
  // composed); anything else is validated through the shared chord model:
  // an illegal shape and a taken chord each show the refusal and KEEP the
  // capture open (plan decisions 3 and 5), a legal chord applies through
  // the ordinary applySettingByKey path (the CLI's twin — the same
  // messages) and closes the capture.
  const handleCaptureKey = (e: React.KeyboardEvent) => {
    if (captureFor == null) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setCaptureFor(null)
      setCaptureError(null)
      return
    }
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
    e.preventDefault()
    const chord = chordFromKeyEvent({
      key: e.key,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
    })
    if (chord == null) {
      setCaptureError(
        'Not a bindable shortcut — use Ctrl+Shift+<letter>, Ctrl+Shift+<digit> or Ctrl+Shift+<ArrowKey> (Meta+, is the open-settings slot). Plain Ctrl+letter and bare keys belong to the terminal.',
      )
      return
    }
    const outcome = applySettingByKey(shortcutActionKey(captureFor), chord, settings)
    if (outcome.ok) {
      onChange(outcome.patch)
      setCaptureFor(null)
      setCaptureError(null)
    } else {
      setCaptureError(outcome.error.message)
    }
  }

  const endCapture = () => {
    setCaptureFor(null)
    setCaptureError(null)
  }

  // One row's Reset (and the bottom Reset-all) go through the same
  // applySettingByKey contract: 'default' removes the override key, the
  // patch carries the whole map.
  const resetAction = (id: ActionId) => {
    const outcome = applySettingByKey(shortcutActionKey(id), 'default', settings)
    if (outcome.ok) onChange(outcome.patch)
  }

  // The Windows lid caveat (#95): when the daemon HOLDS the block, its
  // instruction is the long lid how-to — the Core screen shows a short note
  // plus a dedicated help view instead. Refusals (held:false) and
  // non-Windows caveats (the macOS battery note) render in full: the screen
  // hides nothing.
  const lidHelpShown =
    isWindowsPlatform() && coreStatus?.held === true && !!coreStatus.instruction

  // macOS Core retirement (#113/#114): on macOS the persistent Core switch
  // is retired at the daemon — the section IS Core Session (BETA). Windows/
  // Linux keep the Core switch and get the session controls beside it.
  const macosCore = isMacosPlatform()
  const session = coreStatus?.session ?? null

  // Custom shell entry (#77, fix round 2): the "Custom…" menu item opens a
  // small dialog with the command field. The field prefills with the saved
  // command when one is in effect and it is not already a detected entry.
  // "Use" applies it trimmed; empty does nothing — clearing back to Auto is
  // the picker's "Auto" entry, not an empty command.
  const [customOpen, setCustomOpen] = useState(false)
  const [customShell, setCustomShell] = useState(() => {
    const saved = settings.defaultShell
    if (saved == null) return ''
    return shells.some((s) => s.launchCommand === saved) ? '' : saved
  })
  const customDialogPop = usePopPresence(customOpen)

  // The Core Session length dialog (#114): the switch (macOS) or the Start/
  // Extend buttons open it — a session starts only FROM the dialog, with
  // the default length offered ("90m", the CLI's own example) prefilled
  // every time. Same nested-overlay shape as the custom-shell dialog.
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false)
  const [sessionDialogMode, setSessionDialogMode] = useState<'start' | 'extend'>('start')
  const [sessionDuration, setSessionDuration] = useState('90m')
  const [sessionDialogError, setSessionDialogError] = useState<string | null>(null)
  const sessionDialogPop = usePopPresence(sessionDialogOpen)

  // Escape closes the dialog — the same dismissal key the rename/create
  // inputs use, so the app has one "back out" reflex everywhere. While the
  // custom-shell dialog is open, Escape closes ONLY that dialog; inside a
  // sub-view (Storestation / Core / reset), Escape is the BACK key — one
  // level per press, returning to the main settings page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // The shortcut capture is the innermost layer: Escape cancels IT
      // only (the capture input usually handles this first with its own
      // stopPropagation; the guard covers any path where it did not).
      if (captureFor != null) {
        endCapture()
        return
      }
      if (sessionDialogOpen) {
        setSessionDialogOpen(false)
        return
      }
      if (customOpen) {
        setCustomOpen(false)
        return
      }
      if (view !== 'main') {
        setView('main')
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, customOpen, view, sessionDialogOpen, captureFor])

  // The Import dropdown (HITL round): open state + close on any press outside
  // it — the same interaction pattern as the header's "+" dropdown.
  const [importOpen, setImportOpen] = useState(false)
  const importRef = useRef<HTMLDivElement | null>(null)
  // The Export dropdown (PO round 2, 2026-11-22): the same pattern, one
  // independent menu — opening one never implies the other.
  const [exportOpen, setExportOpen] = useState(false)
  const exportRef = useRef<HTMLDivElement | null>(null)
  // Mount-through-exit holds (v2.1.0 UX polish): the menus (and the two
  // nested dialogs further down) stay mounted for their `.is-closing`
  // animation before unmounting.
  const importPop = usePopPresence(importOpen)
  const exportPop = usePopPresence(exportOpen)
  useEffect(() => {
    if (!importOpen && !exportOpen) return
    const close = (e: PointerEvent) => {
      const inImport =
        importRef.current != null &&
        e.target instanceof Node &&
        importRef.current.contains(e.target)
      const inExport =
        exportRef.current != null &&
        e.target instanceof Node &&
        exportRef.current.contains(e.target)
      if (inImport || inExport) return
      setImportOpen(false)
      setExportOpen(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [importOpen, exportOpen])

  // The Default-shell picker (#77) reuses that exact dropdown interaction —
  // open state + close on any press outside it. The menu is FIXED-positioned
  // from the button's box (fix round 2026-09-11): the settings card has
  // overflow-y: auto, which used to clip the absolute dropdown at the card
  // wall when a long entry (a WSL distro command) widened it. maxWidth keeps
  // the escaped menu on screen; rows ellipsis and carry the full label as
  // their title tooltip.
  const [shellPickerOpen, setShellPickerOpen] = useState(false)
  const [shellPickerPos, setShellPickerPos] = useState({ top: 0, left: 0, maxWidth: 480 })
  const shellPickerRef = useRef<HTMLDivElement | null>(null)
  const shellPickerPop = usePopPresence(shellPickerOpen)
  useEffect(() => {
    if (!shellPickerOpen) return
    const close = (e: PointerEvent) => {
      if (
        shellPickerRef.current != null &&
        e.target instanceof Node &&
        shellPickerRef.current.contains(e.target)
      ) {
        return
      }
      setShellPickerOpen(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [shellPickerOpen])

  // The Agents View placement picker (#135, v2.0.0): the same fixed-dropdown
  // interaction as the shell picker — three options, one choice — down to
  // the same classes (#152, PO 2026-12-14): .shell-picker-button on the
  // anchor, .settings-shell-dropdown on the menu.
  const [placementOpen, setPlacementOpen] = useState(false)
  const [placementPos, setPlacementPos] = useState({ top: 0, left: 0, maxWidth: 360 })
  const placementRef = useRef<HTMLDivElement | null>(null)
  const placementAnchor = useRef<DOMRect | null>(null)
  const placementMenuRef = useRef<HTMLDivElement | null>(null)
  const placementPop = usePopPresence(placementOpen)
  useEffect(() => {
    if (!placementOpen) return
    const close = (e: PointerEvent) => {
      if (
        placementRef.current != null &&
        e.target instanceof Node &&
        placementRef.current.contains(e.target)
      ) {
        return
      }
      setPlacementOpen(false)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [placementOpen])
  // The same below/above flip: a short menu near the card's bottom must open
  // upward, never past the window edge.
  useLayoutEffect(() => {
    if (!placementOpen) return
    const a = placementAnchor.current
    const menu = placementMenuRef.current
    if (a == null || menu == null) return
    const h = menu.offsetHeight
    const below = window.innerHeight - a.bottom - 4
    const above = a.top - 4
    let top = a.bottom + 4
    if (h > below && (h <= above || above >= below)) {
      top = Math.max(4, a.top - h - 4)
    }
    setPlacementPos((p) => (p.top === top ? p : { ...p, top }))
  })

  // --- Livebar segment configurator (v2.0.0 / issue 154) --------------------
  //
  // The drag&drop reorder is the SIDEBAR'S drag ported 1:1 (#154, PO round
  // 4): a press waits until it moves 4px (a wiggle stays a click), then the
  // drag goes live — a floating ghost pill travels with the pointer (its
  // transform mutates imperatively per move, the shell's exact trick), the
  // carrier row dims, and an accent drop line slides between the rows. The
  // landing decision is computeSidebarDrop on FLAT regions (kind
  // 'workspace', parentId null) — the very pure function the workspace list
  // drags through. The list itself holds the PERSISTED order during the
  // whole drag: no live array swapping, the ghost + the line carry the
  // preview, and the release commits ONE onChange. The event-time truth
  // lives in refs (the same discipline as the shell's drag refs). The pure
  // model refuses duplicates/unknowns/emptying (livebarConfig.ts); the
  // buttons only feed it. One segment must always stay.
  type SegDrag = {
    from: number
    label: string
    regions: SidebarRegion[]
    listTop: number
    listScroll: number
    x: number
    y: number
  }
  const [segDrag, setSegDrag] = useState<SegDrag | null>(null)
  const [segDrop, setSegDrop] = useState<SidebarDrop | null>(null)
  const segDragRef = useRef<SegDrag | null>(null)
  const segDropRef = useRef<SidebarDrop | null>(null)
  const segCandidate = useRef<{ from: number; x: number; y: number } | null>(null)
  const segActive = useRef(false)
  const segGhostRef = useRef<HTMLDivElement | null>(null)
  const segListRef = useRef<HTMLUListElement | null>(null)
  const applyLivebarSegments = (next: string[] | null) => {
    if (next == null) return
    onChange({ livebar: { ...settings.livebar, segments: next } })
  }
  // The rows' rects, re-measured on EVERY move (the v1.8.1 discipline the
  // sidebar follows: rects cached at activation go stale — here a resize or
  // the dialog scrolling under a stationary pointer would skew the line).
  const measureSegRegions = (): SidebarRegion[] => {
    const listEl = segListRef.current
    return listEl
      ? [...listEl.querySelectorAll<HTMLElement>('.livebar-config-item')].map((el) => {
          const rect = el.getBoundingClientRect()
          return {
            id: el.dataset.segId ?? '',
            kind: 'workspace' as const,
            parentId: null,
            top: rect.top,
            bottom: rect.bottom,
          }
        })
      : []
  }
  const startSegDrag = (from: number) => (e: React.PointerEvent<HTMLLIElement>) => {
    if (e.button !== 0 || settings.livebar.segments.length < 2) return
    // Buttons and inputs on the row keep their own click semantics (the ×
    // also stopPropagation-s its pointerdown, round 3 — both guards stay).
    if ((e.target as HTMLElement).closest('button, input')) return
    segCandidate.current = { from, x: e.clientX, y: e.clientY }
    const THRESHOLD = 4
    const segments = settings.livebar.segments
    const activate = (x: number, y: number) => {
      const listEl = segListRef.current
      const d = {
        from,
        label: livebarSegmentLabel(segments[from]),
        regions: measureSegRegions(),
        listTop: listEl?.getBoundingClientRect().top ?? 0,
        listScroll: listEl?.scrollTop ?? 0,
        x,
        y,
      }
      segDragRef.current = d
      setSegDrag(d)
      // First line position lands in THIS event — it must not wait for a
      // further move to appear (the sidebar's activation rule).
      const drop = computeSidebarDrop(y, '', d.regions)
      segDropRef.current = drop
      setSegDrop(drop)
    }
    const onMove = (ev: PointerEvent) => {
      const cand = segCandidate.current
      if (cand == null) return
      if (!segActive.current) {
        if (Math.hypot(ev.clientX - cand.x, ev.clientY - cand.y) < THRESHOLD) return
        segActive.current = true
        // Kill any text selection the press started and freeze selection for
        // the whole drag (body.is-dragging — the sidebar's exact classes).
        document.body.classList.add('is-dragging')
        window.getSelection()?.removeAllRanges()
        activate(ev.clientX, ev.clientY)
        return
      }
      const d = segDragRef.current
      if (d == null) return
      // The ghost pill follows the pointer continuously.
      if (segGhostRef.current != null) {
        segGhostRef.current.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 10}px)`
      }
      const regions = measureSegRegions()
      segDragRef.current = { ...d, regions, x: ev.clientX, y: ev.clientY }
      const drop = computeSidebarDrop(ev.clientY, '', regions)
      segDropRef.current = drop
      setSegDrop(drop)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const cand = segCandidate.current
      const drop = segDropRef.current
      segCandidate.current = null
      if (!segActive.current) return
      segActive.current = false
      document.body.classList.remove('is-dragging')
      segDragRef.current = null
      segDropRef.current = null
      setSegDrag(null)
      setSegDrop(null)
      // ONE commit per gesture: the line's beforeId converts to an index in
      // the list the model understands. A landing ON the carrier (beforeId
      // = its neighbor at the same slot) must move nothing — after the
      // forward-move adjustment (insert-before with remove-first semantics,
      // moveNodes' exact rule) it lands back on `from` and the model
      // refuses it (null → no-op).
      if (cand == null) return
      if (drop != null && !drop.rejected) {
        let to =
          drop.beforeId != null
            ? segments.indexOf(drop.beforeId)
            : segments.length
        if (to > cand.from) to -= 1
        applyLivebarSegments(moveLivebarSegment(segments, cand.from, to))
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  // The rows on screen: the persisted order, ALWAYS (the drag previews
  // through the ghost + the drop line, never by reshuffling the list).
  const configuredSegments = settings.livebar.segments
  // The preview row: the SAME shared renderer the livebar page calls, with
  // the sample inputs — one config, three surfaces (the one-config AC).
  const previewCells = renderLivebarCells(LIVEBAR_PREVIEW_ROW, settings.livebar.segments)
  const previewVisible = previewCells.filter((c) => c.text !== '')

  // Reset arming (#74): the first click ARMS (label changes to the confirm
  // question), only the second fires the reset. Two deliberate clicks — a
  // stray press can never wipe the store.
  const [resetArmed, setResetArmed] = useState(false)

  const openSessionDialog = (mode: 'start' | 'extend') => {
    setSessionDialogMode(mode)
    setSessionDuration('90m')
    setSessionDialogError(null)
    setSessionDialogOpen(true)
  }

  const applySessionDialog = () => {
    const secs = parseSessionDuration(sessionDuration)
    if (secs == null) {
      setSessionDialogError('Use a length like 45s, 90m or 2h.')
      return
    }
    setSessionDialogOpen(false)
    if (sessionDialogMode === 'extend') {
      onSessionExtend?.(secs)
    } else {
      onSessionStart?.(secs)
    }
  }

  // The picker's menu rows and the label the button shows for the value in
  // effect ("Auto" when nothing is set). pickerOptions already appends a
  // saved custom command, so the current value is always on the list.
  const shellOptions = pickerOptions(shells, settings.defaultShell)
  const currentShell =
    shellOptions.find((o) => o.value === (settings.defaultShell ?? null)) ?? shellOptions[0]
  const currentShellLabel = currentShell?.label ?? 'Auto'

  // The Agents View picker's button label — the chosen option's text, "Off"
  // never silently missing (the default is a real choice, not an absence).
  const placementLabel =
    AGENTS_PLACEMENT_OPTIONS.find((o) => o.value === settings.agentsViewPlacement)?.label ??
    AGENTS_PLACEMENT_OPTIONS[0].label

  // Flip (fix round 3, 2026-09-11 — replaces the shrink/scroll attempt): the
  // menu opens BELOW the button by default, but never past the umux window's
  // bottom edge — when there is no room below it opens ABOVE the button
  // instead (that side with more room when neither fits). Measured in a
  // layout effect, before paint, so the flip never flickers; the state bail
  // keeps re-renders from looping.
  const pickerMenuRef = useRef<HTMLDivElement | null>(null)
  const pickerAnchor = useRef<DOMRect | null>(null)
  useLayoutEffect(() => {
    if (!shellPickerOpen) return
    const a = pickerAnchor.current
    const menu = pickerMenuRef.current
    if (a == null || menu == null) return
    const h = menu.offsetHeight
    const below = window.innerHeight - a.bottom - 4
    const above = a.top - 4
    let top = a.bottom + 4
    if (h > below && (h <= above || above >= below)) {
      top = Math.max(4, a.top - h - 4)
    }
    setShellPickerPos((p) => (p.top === top ? p : { ...p, top }))
  })

  return (
    <>
      <div
        className={`modal-overlay${closing ? ' is-closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        data-testid="settings-dialog"
        onClick={onClose}
      >
      <div className="modal-card modal-card--settings" onClick={(e) => e.stopPropagation()}>
        <div className="modal-card__header">
          <span className="modal-card__title settings-dialog__title">
            {view === 'storestation'
              ? 'umux Storestation'
              : view === 'core'
                ? macosCore
                  ? 'umux Core Session'
                  : 'umux Core'
                : view === 'core-lid-help'
                  ? 'umux Core'
                  : view === 'reset'
                    ? 'Reset umux'
                    : view === 'livebar'
                      ? 'umux Livebar'
                      : view === 'accent'
                        ? 'Accent & Background'
                        : 'Settings'}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close settings"
            title="Close settings"
            onClick={onClose}
          >
            <IconX />
          </button>
        </div>

        {/* The main settings page (2026-10-02 rework, Adam): EVERYTHING
            below — switches, shell picker, updates, import, reset, footnote
            — hides while the Storestation view is open. That view shows only
            Back and the Storestation controls, nothing else. */}
        {view === 'main' && (
          <>
        <SettingsToggle
          label="Desktop notifications"
          checked={settings.notificationsEnabled}
          testId="toggle-notifications"
          onToggle={(next) => onChange({ notificationsEnabled: next })}
        />
        <SettingsToggle
          label="Agent status indicators"
          checked={settings.agentStatusEnabled}
          testId="toggle-agent-status"
          onToggle={(next) => onChange({ agentStatusEnabled: next })}
        />
        <SettingsToggle
          label="Session restore"
          checked={settings.sessionRestoreEnabled}
          testId="toggle-session-restore"
          onToggle={(next) => onChange({ sessionRestoreEnabled: next })}
        />
        <SettingsToggle
          label="Listening-ports tooltip"
          checked={settings.portsTooltipEnabled}
          testId="toggle-ports-tooltip"
          onToggle={(next) => onChange({ portsTooltipEnabled: next })}
        />
        {/* #80 (v1.6.0): hides the git-branch labels on tab rows. */}
        <SettingsToggle
          label="Git branch on tab rows"
          checked={settings.showTabBranch}
          testId="toggle-show-tab-branch"
          onToggle={(next) => onChange({ showTabBranch: next })}
        />
        {/* #81 (v1.6.0): one line per tab on workspace rows — chip + folder. */}
        <SettingsToggle
          label="Show per-tab folders on workspaces"
          checked={settings.showTabFolders}
          testId="toggle-show-tab-folders"
          onToggle={(next) => onChange({ showTabFolders: next })}
        />

        {/* Agents View placement (#135, v2.0.0): ONE choice — off (the
            default; the sidebar behaves exactly as before), a docked split
            at the bottom of the Local view, or a separate [Agents] switcher
            tab. The control IS the Default-shell picker (#152, PO
            2026-12-14): the same press-styled .shell-picker-button, the same
            fixed .settings-shell-dropdown menu and the same on-screen cap —
            one pattern, two rows. Reports UPWARD through the usual onChange
            round-trip, so it takes effect immediately — no restart. */}
        <div className="settings-row">
          <div className="settings-row__text">
            <span className="settings-row__label">Agents View</span>
            <span className="settings-row__description">
              Where running local agents are listed.
            </span>
          </div>
          <div className="settings-import" ref={placementRef}>
            <button
              type="button"
              className="btn-primary shell-picker-button"
              data-testid="agents-placement-picker"
              aria-label="Agents View placement"
              aria-haspopup="menu"
              aria-expanded={placementOpen}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                placementAnchor.current = r
                setPlacementPos({
                  top: r.bottom + 4,
                  left: r.left,
                  maxWidth: Math.min(480, window.innerWidth - r.left - 8),
                })
                setPlacementOpen((o) => !o)
              }}
            >
              {placementLabel}
            </button>
            {placementPop.mounted && (
              <div
                ref={placementMenuRef}
                className={`create-dropdown settings-shell-dropdown${placementPop.closing ? ' is-closing' : ''}`}
                role="menu"
                data-testid="agents-placement-menu"
                style={{
                  top: placementPos.top,
                  left: placementPos.left,
                  maxWidth: placementPos.maxWidth,
                }}
              >
                {AGENTS_PLACEMENT_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    className="menu-item"
                    role="menuitem"
                    data-testid={`agents-placement-${o.value}`}
                    title={o.label}
                    onClick={() => {
                      setPlacementOpen(false)
                      onChange({ agentsViewPlacement: o.value })
                    }}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Launch mode (#78, v1.9.0 F1): what plain `umux` opens — this app
            ("gui", the default) or umux Terminal ("tui"). The key is the SAME
            `defaultLaunchMode` the store already carries and
            `umux config set default-launch-mode` writes; the switch flips it
            through the usual onChange round-trip, nothing else. */}
        <SettingsToggle
          label="Plain umux opens the Terminal"
          checked={settings.defaultLaunchMode === 'tui'}
          testId="toggle-launch-mode"
          onToggle={(next) => onChange({ defaultLaunchMode: next ? 'tui' : 'gui' })}
        />

        {/* Default shell (#77, v1.6.0): what every newly opened LOCAL tab
            spawns through. The picker is the SAME dropdown the sidebar "+"
            uses — a press-styled button unfolding a .create-dropdown menu —
            listing "Auto" (null = the backend fallback chain, today's
            behavior) plus the shells the pure ShellDetector ranked from the
            raw probes; the "Custom…" item opens the command dialog. A value
            rides pty_open verbatim. */}
        <div className="settings-row">
          <div className="settings-row__text">
            <span className="settings-row__label">Default shell</span>
            <span className="settings-row__description">
              Shell for newly opened tabs. SSH tabs keep the remote default.
            </span>
          </div>
          <div className="settings-import" ref={shellPickerRef}>
            <button
              type="button"
              className="btn-primary shell-picker-button"
              data-testid="shell-picker"
              aria-label="Default shell"
              aria-haspopup="menu"
              aria-expanded={shellPickerOpen}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                pickerAnchor.current = r
                setShellPickerPos({
                  top: r.bottom + 4,
                  left: r.left,
                  // Stay on screen however wide the entries are (the menu may
                  // hang past the card — that is the point); vertical fitting
                  // is the flip logic's job, not a width shrink.
                  maxWidth: Math.min(480, window.innerWidth - r.left - 8),
                })
                setShellPickerOpen((o) => !o)
              }}
            >
              {currentShellLabel}
            </button>
            {shellPickerPop.mounted && (
              <div
                ref={pickerMenuRef}
                className={`create-dropdown settings-shell-dropdown${shellPickerPop.closing ? ' is-closing' : ''}`}
                role="menu"
                data-testid="shell-picker-menu"
                style={{
                  top: shellPickerPos.top,
                  left: shellPickerPos.left,
                  maxWidth: shellPickerPos.maxWidth,
                }}
              >
                {shellOptions.map((o) => (
                  <button
                    key={o.value ?? '__auto'}
                    className="menu-item"
                    role="menuitem"
                    title={o.label}
                    onClick={() => {
                      setShellPickerOpen(false)
                      onChange({ defaultShell: o.value })
                    }}
                  >
                    {o.label}
                  </button>
                ))}
                {/* Custom… (fix round 2): a menu item, not a permanent row —
                    picking it opens the small command dialog below. */}
                <button
                  className="menu-item"
                  role="menuitem"
                  data-testid="shell-custom-item"
                  onClick={() => {
                    setShellPickerOpen(false)
                    setCustomOpen(true)
                  }}
                >
                  Custom…
                </button>
              </div>
            )}
          </div>
        </div>

        {/* App updates (issue #66): check on demand + one-click install.
            Both buttons live in the same right-hand slot as the Import
            button; the busy states (checking/downloading) disable them so
            two updates can never race. */}
        {updates != null && (
          <>
            <div className="settings-row">
              <div className="settings-row__text">
                <span className="settings-row__label">App updates</span>
              </div>
              <div className="settings-import">
                {updates.state.kind === 'available' && (
                  <button
                    type="button"
                    className="btn-primary"
                    data-testid="update-install"
                    onClick={updates.onInstall}
                  >
                    Download &amp; restart
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="update-check"
                  disabled={updates.state.kind === 'checking' || updates.state.kind === 'downloading'}
                  onClick={updates.onCheck}
                >
                  Check for updates
                </button>
              </div>
            </div>
            <UpdatesStatus state={updates.state} appVersion={appVersion} />
          </>
        )}

        {/* Import + Export row (#80 rework, PO round 2): TWO buttons in the
            right-hand slot. Import unfolds "from cmux" (hidden on Windows,
            v1.2.0 decision #4 — but the BUTTON stays there for the Terminal
            item, which works everywhere) and "from umux Terminal". Export
            unfolds "to umux Terminal" (the wizard) and "to file (.json)" (a
            direct Downloads write). The file export's outcome mirrors back
            as the status line under the row; a busy write disables its item
            so two writes never race. */}
        {((onImportWizard != null && !isWindowsPlatform()) ||
          onTransferWizard != null ||
          onExportFile != null) && (
          <>
            <div className="settings-row">
              <div className="settings-row__text">
                <span className="settings-row__label">
                  Import / export your layouts
                </span>
              </div>
              <div className="settings-import settings-import--pair">
                {((onImportWizard != null && !isWindowsPlatform()) ||
                  onTransferWizard != null) && (
                  <div className="settings-import" ref={importRef}>
                    <button
                      type="button"
                      className="btn-primary"
                      data-testid="import-toggle"
                      aria-expanded={importOpen}
                      onClick={() => setImportOpen((o) => !o)}
                    >
                      Import
                    </button>
                    {importPop.mounted && (
                      <div
                        className={`create-dropdown${importPop.closing ? ' is-closing' : ''}`}
                        role="menu"
                      >
                        {onImportWizard != null && !isWindowsPlatform() && (
                          <button
                            className="menu-item"
                            role="menuitem"
                            data-testid="import-cmux"
                            onClick={() => {
                              setImportOpen(false)
                              onImportWizard()
                            }}
                          >
                            from cmux
                          </button>
                        )}
                        {/* v2.1.0 (story #65): the herdr import beside cmux,
                            the SAME Windows gating (hidden until herdr's
                            file layout is observed there — the recorded
                            cmux precedent; one line to revert). */}
                        {onHerdrWizard != null && !isWindowsPlatform() && (
                          <button
                            className="menu-item"
                            role="menuitem"
                            data-testid="import-herdr"
                            onClick={() => {
                              setImportOpen(false)
                              onHerdrWizard()
                            }}
                          >
                            from herdr
                          </button>
                        )}
                        {onTransferWizard != null && (
                          <button
                            className="menu-item"
                            role="menuitem"
                            data-testid="import-terminal"
                            onClick={() => {
                              setImportOpen(false)
                              onTransferWizard('import')
                            }}
                          >
                            from umux Terminal
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {((onTransferWizard != null || onExportFile != null) && (
                  <div className="settings-import" ref={exportRef}>
                    <button
                      type="button"
                      className="btn-primary"
                      data-testid="export-toggle"
                      aria-expanded={exportOpen}
                      onClick={() => setExportOpen((o) => !o)}
                    >
                      Export
                    </button>
                    {exportPop.mounted && (
                      <div
                        className={`create-dropdown${exportPop.closing ? ' is-closing' : ''}`}
                        role="menu"
                      >
                        {onTransferWizard != null && (
                          <button
                            className="menu-item"
                            role="menuitem"
                            data-testid="export-terminal"
                            onClick={() => {
                              setExportOpen(false)
                              onTransferWizard('export')
                            }}
                          >
                            to umux Terminal
                          </button>
                        )}
                        {onExportFile != null && (
                          <button
                            className="menu-item"
                            role="menuitem"
                            data-testid="export-file"
                            disabled={exportStatus?.kind === 'busy'}
                            onClick={() => {
                              setExportOpen(false)
                              onExportFile()
                            }}
                          >
                            to file (.json)
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            {exportStatus != null && (
              <p
                className={`settings-status${exportStatus.kind === 'error' ? ' settings-status--error' : ''}`}
                data-testid="export-status"
              >
                {exportStatus.text}
              </p>
            )}
          </>
        )}
        {/* Close of the view==='main' fragment — everything above is the
            main settings page only. */}
        </>
      )}

        {/* umux Storestation (#86, v1.7.0; 2026-10-02 rework, Adam): the
            main settings page keeps only ONE entry control — a full-width,
            plain-text button in the workspace folder-open button's style
            (no description line). It opens the dedicated Storestation view
            below. Sits OUTSIDE the view==='main' fragment — opening it
            replaces the whole settings page. The parent still owns the whole
            flow: toggle ON spawns/connects the daemon before the setting
            persists; toggle OFF with live sessions asks for a confirmation
            THERE (this component stays invoke-free). */}
        {onStorestationToggle != null && view === 'main' && (
          <button
            type="button"
            className="settings-nav-entry"
            data-testid="storestation-open"
            aria-label="umux Storestation"
            onClick={() => setView('storestation')}
          >
            umux Storestation
          </button>
        )}

        {/* umux Core (v1.7.5 phase 2, #94): the second entry button, same
            full-width plain-text pattern — "umux Core (Always-On)". Like
            Storestation, opening it replaces the whole settings page; the
            parent owns the whole flow (spawn daemon if absent → core.set →
            mirror the daemon's answer). */}
        {onCoreToggle != null && view === 'main' && (
          <button
            type="button"
            className="settings-nav-entry"
            data-testid="core-open"
            aria-label={macosCore ? 'umux Core Session' : 'umux Core (Always-On)'}
            onClick={() => setView('core')}
          >
            {macosCore ? 'umux Core Session' : 'umux Core (Always-On)'}
          </button>
        )}

        {/* umux Livebar (v2.0.0, #177–#184): the third entry button, the same
            full-width plain-text pattern. The switch, the drag&drop
            configurator and the live preview live on the dedicated screen
            (PO 2026-12-14, #154 — nothing inline on the main page anymore);
            enabled:true stays the recorded PO exception to off-by-default,
            and the switch gates the tray icon through the backend's
            create/remove lifecycle on save. */}
        {view === 'main' && (
          <button
            type="button"
            className="settings-nav-entry"
            data-testid="livebar-open"
            aria-label="umux Livebar"
            onClick={() => setView('livebar')}
          >
            umux Livebar
          </button>
        )}

        {/* Accent & Background (v2.1.0 PO rounds, #166): the fourth entry
            button, the same full-width plain-text pattern — the TWO
            independent pickers (the eight palette swatches, the rainbow
            Custom input, Default and the live preview, once for accent and
            once for background) live on their own screen exactly like
            Livebar's configurator; opening it replaces the whole settings
            page. */}
        {view === 'main' && (
          <button
            type="button"
            className="settings-nav-entry"
            data-testid="accent-open"
            aria-label="Accent & Background"
            onClick={() => setView('accent')}
          >
            Accent &amp; Background
          </button>
        )}

        {/* Shortcuts (v2.2.0, #176): the fifth entry button, the same
            full-width plain-text pattern — with the keyboard glyph the
            issue names, the first entry of this row style to carry one.
            The capture UI, the conflict rules and the resets live on the
            dedicated screen; opening it replaces the whole settings page. */}
        {view === 'main' && (
          <button
            type="button"
            className="settings-nav-entry"
            data-testid="shortcuts-open"
            aria-label="Shortcuts"
            onClick={() => setView('shortcuts')}
          >
            Shortcuts
          </button>
        )}

        {/* The Storestation view itself (2026-10-02 rework, Adam): the Back
            button, the two switches and the live status line — nothing else,
            the main settings page is fully replaced. Left via Back or
            Escape. Same upward contracts as before — nothing about the flow
            changed, only where the controls live. */}
        {view === 'storestation' && onStorestationToggle != null && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('main')}
            >
              ← Back
            </button>
            <div className="settings-row" data-testid="storestation-daemon-row">
              <div className="settings-row__text">
                <span className="settings-row__label">umux Storestation</span>
                <span className="settings-row__description">
                  Keep terminal sessions running after umux closes. When off,
                  umux behaves exactly as before.
                </span>
              </div>
              <SettingsToggle
                label="umux Storestation daemon"
                checked={settings.storestation.daemonEnabled}
                testId="toggle-storestation"
                onToggle={onStorestationToggle}
              />
            </div>
            {/* The second control (#89, story 108 complete): start the
                daemon headless at login. Same pessimistic flow as the
                daemon toggle — the parent installs/removes the OS mechanism
                first, and only success persists the switch. */}
            {onStorestationAutostartToggle != null && (
              <div className="settings-row" data-testid="storestation-autostart-row">
                <div className="settings-row__text">
                  <span className="settings-row__label">Start daemon at login</span>
                  <span className="settings-row__description">
                    Launches the umux Storestation daemon in the background
                    when you log in, no window, sessions keep running even
                    before umux opens.
                  </span>
                </div>
                <SettingsToggle
                  label="umux Storestation autostart"
                  checked={settings.storestation.autostartEnabled}
                  testId="toggle-storestation-autostart"
                  onToggle={onStorestationAutostartToggle}
                />
              </div>
            )}
            {/* The version-gate error card (v1.7.6 P2, #102): when the
                daemon-client driver could not make the daemon compatible
                (newer-major daemon, malformed handshake, failed replace),
                the router carries the reason here — a clear card INSTEAD of
                a crash. Cleared on the next successful connect or when the
                user switches Storestation off. */}
            {storestationStatus?.gateError != null && storestationStatus.gateError !== '' && (
              <div
                className="settings-status settings-status--error"
                data-testid="storestation-gate-error"
                role="alert"
              >
                {storestationStatus.gateError}
              </div>
            )}
            {storestationStatus != null && (
              <p className="settings-status" data-testid="storestation-status">
                {storestationStatus.running
                  ? `Daemon running${storestationStatus.version ? ` (v${storestationStatus.version})` : ''} — ${storestationStatus.sessions ?? 0} session${(storestationStatus.sessions ?? 0) === 1 ? '' : 's'}.`
                  : 'Daemon stopped.'}
              </p>
            )}
          </>
        )}

        {/* The Core view itself (v1.7.5 phase 2, #94; platform-aware since
            #113/#114, macOS-only Core Session since the 2026-11-15 hotfix):
            Back, then — macOS: the Core Session switch (BETA badge, Insomnia
            info line); Windows/Linux: the Always-On switch only (Core
            Session is refused by the daemon there). The switches mirror the
            DAEMON's reported state (coreStatus), not local UI state: a
            failed op leaves the mirror untouched and the error renders
            below, so nothing is ever silent. */}
        {view === 'core' && onCoreToggle != null && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('main')}
            >
              ← Back
            </button>
            {macosCore ? (
              /* macOS (#113/#114): no Core switch — this IS the section.
                  Flipping it ON opens the length dialog (a session starts
                  only from there); flipping it OFF stops the live session. */
              <div className="settings-row" data-testid="core-session-row">
                <div className="settings-row__text">
                  <span className="settings-row__label">
                    Core Session{' '}
                    <span className="settings-badge" data-testid="core-session-beta">
                      BETA
                    </span>
                  </span>
                  <span
                    className="settings-row__description"
                    data-testid="core-session-insomnia"
                  >
                    Inspired by the Insomnia project — only the technology,
                    no menu bar. Keeps this Mac awake for a time you pick,
                    then ends by itself.
                  </span>
                </div>
                <SettingsToggle
                  label="Core Session"
                  checked={session?.active ?? false}
                  testId="toggle-core-session"
                  onToggle={(next) => {
                    if (next) {
                      openSessionDialog('start')
                    } else {
                      onSessionStop?.()
                    }
                  }}
                />
              </div>
            ) : (
              <div className="settings-row" data-testid="core-row">
                <div className="settings-row__text">
                  <span className="settings-row__label">umux Core (Always-On)</span>
                  <span className="settings-row__description">
                    Keeps your machine awake while it sits idle. The screen may
                    turn off.
                  </span>
                </div>
                <SettingsToggle
                  label="umux Core (Always-On)"
                  checked={coreStatus?.enabled ?? false}
                  testId="toggle-core"
                  onToggle={onCoreToggle}
                />
              </div>
            )}
            {/* The session's live readouts (#114): the countdown while a
                session is active and the daemon-recorded end state after
                expiry/stop. macOS-only in practice — Core Session is
                refused by the daemon off the Mac (2026-11-15 hotfix), so
                these render only where a session can exist; the daemon's
                mirror drives them, never local guessing. */}
            {onSessionStart != null && (
              <>
                {session?.active === true && session.endsAt != null && (
                  <SessionCountdown
                    endsAt={session.endsAt}
                    onExpired={() => onSessionExpiry?.()}
                  />
                )}
                {session?.active !== true && session?.lastEndedAt != null && (
                  <p className="settings-status" data-testid="core-session-ended">
                    Session ended at {formatSessionClock(session.lastEndedAt)}.
                  </p>
                )}
              </>
            )}
            {storestationStatus != null && (
              <p className="settings-status" data-testid="core-status">
                {storestationStatus.running
                  ? `Daemon running${storestationStatus.version ? ` (v${storestationStatus.version})` : ''} — sleep prevention ${coreStatus?.held ? 'held.' : 'NOT held.'}`
                  : 'Daemon stopped.'}
              </p>
            )}
            {lidHelpShown ? (
              <>
                <p className="settings-status" data-testid="core-lid-note">
                  Heads-up: closing the lid follows your Windows power plan,
                  not this switch.
                </p>
                <button
                  type="button"
                  className="settings-nav-entry"
                  data-testid="core-lid-help"
                  onClick={() => setView('core-lid-help')}
                >
                  How to keep the machine awake with the lid closed…
                </button>
              </>
            ) : (
              coreStatus?.instruction != null &&
              coreStatus.instruction !== '' && (
                <p className="settings-status" data-testid="core-instruction">
                  {coreStatus.instruction}
                </p>
              )
            )}
            {coreStatus?.error != null && coreStatus.error !== '' && (
              <p className="settings-status settings-status--error" data-testid="core-error">
                {coreStatus.error}
              </p>
            )}
          </>
        )}

        {/* The Windows lid help view (issue #95 follow-up): the step list
            the short caveat's button opens. The Control Panel path works on
            Windows 10 and 11 alike — the modern Settings app has no lid
            switch. Back returns to the Core view; Escape keeps the dialog's
            one-reflex rule (sub-view → main). */}
        {view === 'core-lid-help' && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('core')}
            >
              ← Back
            </button>
            <div data-testid="core-lid-help-view">
              <div className="settings-row">
                <div className="settings-row__text">
                  <span className="settings-row__label">
                    Keep the machine awake with the lid closed
                  </span>
                  <span className="settings-row__description">
                    umux Core already stops idle sleep. Closing the lid is a
                    separate Windows power-plan rule no app can change for
                    you — set it once, yourself:
                  </span>
                </div>
              </div>
              <ol className="settings-steps">
                <li>
                  Open the <strong>Start</strong> menu, type{' '}
                  <strong>Control Panel</strong> and press Enter. (Works on
                  Windows 10 and 11 — the new Settings app has no lid switch.)
                </li>
                <li>
                  Go to <strong>Hardware and Sound → Power Options</strong>.
                </li>
                <li>
                  In the left sidebar, click{' '}
                  <strong>“Choose what closing the lid does”</strong>.
                </li>
                <li>
                  Next to <strong>“When I close the lid:”</strong> pick{' '}
                  <strong>“Do nothing”</strong> — at least for{' '}
                  <strong>Plugged in</strong> (and for <strong>On battery</strong>{' '}
                  only if you accept a faster drain).
                </li>
                <li>
                  Click <strong>Save changes</strong>.
                </li>
              </ol>
              <p className="settings-status">
                Careful: with the lid set to “Do nothing”, a closed laptop
                keeps running — never pack it into a bag while it’s awake.
              </p>
            </div>
          </>
        )}

        {/* Factory reset (#74; 2026-10-02 rework, Adam — same shape as the
            Storestation view): the main page keeps only the "Reset umux…"
            entry button UNDER the Storestation one. Clicking opens a
            dedicated screen with the description and the two-click confirm;
            the arm/confirm flow itself is unchanged. */}
        {onResetAll != null && view === 'main' && (
          <button
            type="button"
            className="settings-nav-entry"
            data-testid="reset-open"
            aria-label="Reset umux"
            onClick={() => setView('reset')}
          >
            Reset umux…
          </button>
        )}
        {view === 'reset' && onResetAll != null && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('main')}
            >
              ← Back
            </button>
            <div className="settings-row" data-testid="reset-row">
              <div className="settings-row__text">
                <span className="settings-row__label">Reset umux</span>
                <span className="settings-row__description">
                  Removes all workspaces, layouts and settings, then restarts
                  umux. This cannot be undone.
                </span>
              </div>
              <div className="settings-import">
                <button
                  type="button"
                  className={resetArmed ? 'btn-danger' : 'btn-secondary'}
                  data-testid="reset-button"
                  onClick={() => {
                    if (!resetArmed) {
                      setResetArmed(true)
                      return
                    }
                    setResetArmed(false)
                    onResetAll()
                  }}
                >
                  {resetArmed ? 'Really reset everything?' : 'Reset umux…'}
                </button>
              </div>
            </div>
          </>
        )}

        {/* The Livebar view itself (v2.0.0, #154; PO 2026-12-14): the whole
            former inline section moved here 1:1 — the switch, the drag&drop
            segment configurator and the live preview row — navigated exactly
            like Storestation/Core: the entry button opens it, Back or
            Escape returns, the main settings page is fully replaced. One
            config drives the panel, the tray menu and this preview (the
            shared renderer draws all three). */}
        {view === 'livebar' && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('main')}
            >
              ← Back
            </button>
            <SettingsToggle
              label="umux Livebar (system tray icon)"
              checked={settings.livebar.enabled}
              testId="toggle-livebar"
              onToggle={(next) =>
                onChange({ livebar: { ...settings.livebar, enabled: next } })
              }
            />
            {settings.livebar.enabled && (
              <>
                <div className="settings-row">
                  <div className="settings-row__text">
                    <span className="settings-row__label">Agent row segments</span>
                    <span className="settings-row__description">
                      Drag to reorder the agent row; add from the pool; at least
                      one stays. The panel, the tray menu and the preview all
                      follow this order.
                    </span>
                  </div>
                </div>
                <div className="livebar-configurator" data-testid="livebar-configurator">
                  <ul
                    className="livebar-config-list"
                    data-testid="livebar-config-list"
                    ref={segListRef}
                  >
                    {configuredSegments.map((seg, i) => (
                      <li
                        key={seg}
                        className={`livebar-config-item${
                          segDrag != null && segDrag.from === i ? ' is-dragged' : ''
                        }`}
                        data-testid={`livebar-config-${seg}`}
                        data-seg-id={seg}
                        onPointerDown={startSegDrag(i)}
                      >
                        <span className="livebar-config-grip" aria-hidden="true">
                          ⋮⋮
                        </span>
                        <span className="livebar-config-name">
                          {livebarSegmentLabel(seg)}
                        </span>
                        <button
                          type="button"
                          className="icon-btn livebar-config-remove"
                          aria-label={`Remove ${livebarSegmentLabel(seg)}`}
                          title={
                            configuredSegments.length <= 1
                              ? 'The row needs at least one segment'
                              : `Remove ${livebarSegmentLabel(seg)}`
                          }
                          disabled={configuredSegments.length <= 1}
                          onPointerDown={(e) => {
                            // The press on × is a click's beginning, not a
                            // grab of the row: the row's pointerdown would
                            // otherwise start the live-reorder drag and the
                            // click never landed (154, PO 2026-12-15).
                            // stopPropagation keeps the pointer-based
                            // live-reorder intact from every other pixel of
                            // the row — no drag threshold to disturb it.
                            e.stopPropagation()
                          }}
                          onClick={(e) => {
                            e.stopPropagation()
                            applyLivebarSegments(removeLivebarSegment(settings.livebar.segments, seg))
                          }}
                        >
                          <IconX />
                        </button>
                      </li>
                    ))}
                    {/* The sidebar's live insertion line: follows the pointer
                        while a segment drags, drawing the honest landing slot
                        in the list's own content coordinates. */}
                    {segDrag != null && segDrop?.lineTop != null && (
                      <div
                        className="drag-line"
                        style={{
                          top: dropLineInList(segDrop.lineTop, segDrag.listTop, segDrag.listScroll),
                        }}
                      />
                    )}
                  </ul>
                  {LIVEBAR_SEGMENTS.filter((s) => !configuredSegments.includes(s)).length > 0 && (
                    <div className="livebar-pool" data-testid="livebar-pool">
                      {LIVEBAR_SEGMENTS.filter((s) => !configuredSegments.includes(s)).map(
                        (s) => (
                          <button
                            key={s}
                            type="button"
                            className="livebar-pool-chip"
                            data-testid={`livebar-pool-${s}`}
                            onClick={() => applyLivebarSegments(addLivebarSegment(settings.livebar.segments, s))}
                          >
                            + {livebarSegmentLabel(s)}
                          </button>
                        ),
                      )}
                    </div>
                  )}
                </div>
                {/* The sidebar's drag ghost (round 4): a pill with the
                    dragged segment's name travels just under the pointer —
                    React seeds the transform once at activation, the window
                    pointermove mutates it imperatively from there. Fixed
                    positioning = viewport space, exactly the shell's pill. */}
                {segDrag != null && (
                  <div
                    className="drag-ghost"
                    ref={segGhostRef}
                    style={{ transform: `translate(${segDrag.x + 12}px, ${segDrag.y + 10}px)` }}
                  >
                    <span>{segDrag.label}</span>
                  </div>
                )}
                <div className="settings-row">
                  <div className="settings-row__text">
                    <span className="settings-row__label">Preview</span>
                    <span className="settings-row__description">
                      A sample agent row, rendered by the same code as the panel.
                    </span>
                  </div>
                </div>
                <div className="livebar-preview" data-testid="livebar-preview">
                  {previewVisible.length > 0 ? (
                    previewVisible.map((c) => (
                      <span
                        key={c.segment}
                        className={`livebar-preview-cell livebar-preview-cell--${c.segment}`}
                      >
                        {c.text}
                      </span>
                    ))
                  ) : (
                    <span className="livebar-preview-cell">Agent</span>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {/* The Accent view itself (v2.1.0 PO round, #166): the former
            inline settings-row moved here 1:1 — the label + description row,
            then the picker — navigated exactly like Storestation/Core/
            Livebar: the entry button opens it, Back or Escape returns, the
            main settings page is fully replaced. The pick reports through
            the usual onChange round-trip; the shell applies the root
            variables (--accent / --accent-soft / --accent-line /
            --on-accent), immediately, no restart. A workspace/tab/group
            carrying its own color keeps it (item color > global accent,
            structurally in place). */}
        {view === 'accent' && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('main')}
            >
              ← Back
            </button>
            <div className="settings-row" data-testid="accent-section">
              <div className="settings-row__text">
                <span className="settings-row__label">Accent color</span>
                <span className="settings-row__description">
                  The color rails, highlights and buttons follow.
                </span>
              </div>
            </div>
            <div
              className="accent-picker accent-picker--page"
              role="radiogroup"
              aria-label="Accent color"
            >
              {COLOR_PALETTE.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  className={`accent-swatch${settings.accent === c.hex ? ' is-picked' : ''}`}
                  aria-label={`Accent ${c.name}`}
                  title={c.name}
                  aria-pressed={settings.accent === c.hex}
                  data-testid={`accent-${c.hex}`}
                  onClick={() => onChange({ accent: c.hex })}
                >
                  <span className="accent-swatch__fill" style={{ background: c.hex }} />
                </button>
              ))}
              {/* Custom: the native <input type="color"> (emits exactly
                  lowercase #rrggbb), uncontrolled and reset after every pick
                  so re-picking the current color still fires change. The
                  swatch itself is the rainbow ring (issue 163 PO round) —
                  visually distinct from the palette dots. */}
              <input
                type="color"
                className={`accent-swatch accent-swatch--custom${settings.accent !== 'default' && settings.accent !== DEFAULT_ACCENT ? ' is-picked' : ''}`}
                aria-label="Accent Custom"
                title="Custom"
                defaultValue={DEFAULT_ACCENT}
                data-testid="accent-custom"
                onChange={(e) => {
                  const hex = e.currentTarget.value
                  e.currentTarget.value = DEFAULT_ACCENT
                  onChange({ accent: hex })
                }}
              />
              {/* Default: clears to the stylesheet's blue. */}
              <button
                type="button"
                className={`accent-swatch accent-swatch--default${settings.accent === 'default' ? ' is-picked' : ''}`}
                aria-label="Accent Default"
                title="Default"
                aria-pressed={settings.accent === 'default'}
                data-testid="accent-default"
                onClick={() => onChange({ accent: 'default' })}
              >
                <span
                  className="accent-swatch__fill accent-swatch__fill--default"
                  style={{ background: DEFAULT_ACCENT }}
                />
              </button>
              {/* Live preview: what the current accent paints (fill + the
                  on-accent ink the luminance helper picks). */}
              <span
                className="accent-swatch__preview"
                data-testid="accent-preview"
                title="Current accent"
                style={{
                  background:
                    settings.accent === 'default' ? DEFAULT_ACCENT : settings.accent,
                  color: onAccentFor(
                    settings.accent === 'default' ? DEFAULT_ACCENT : settings.accent,
                  ),
                }}
              >
                Aa
              </span>
            </div>

            {/* The Background picker (#166 PO round 3): the SECOND picker of
                this screen, INDEPENDENT of the accent above — accent colors
                elements, background tints the big surfaces (the window, top
                bar, sidebar; a low-alpha blade wash, src/appBg.ts). Its own
                value, its own persistence: a pick here never touches the
                accent, and vice versa. The palette/Custom/Default contract
                mirrors the accent picker 1:1; the preview shows the tinted
                app surface the pick produces. */}
            <div className="settings-row" data-testid="bg-section">
              <div className="settings-row__text">
                <span className="settings-row__label">Background</span>
                <span className="settings-row__description">
                  The window, top bar and sidebar tint pale toward this color.
                </span>
              </div>
            </div>
            <div
              className="accent-picker accent-picker--page"
              role="radiogroup"
              aria-label="Background"
            >
              {COLOR_PALETTE.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  className={`accent-swatch${settings.bg === c.hex ? ' is-picked' : ''}`}
                  aria-label={`Background ${c.name}`}
                  title={c.name}
                  aria-pressed={settings.bg === c.hex}
                  data-testid={`bg-${c.hex}`}
                  onClick={() => onChange({ bg: c.hex })}
                >
                  <span className="accent-swatch__fill" style={{ background: c.hex }} />
                </button>
              ))}
              {/* Custom: the native <input type="color"> — the accent
                  picker's contract verbatim (lowercase #rrggbb, uncontrolled,
                  reset after every pick). */}
              <input
                type="color"
                className={`accent-swatch accent-swatch--custom${settings.bg !== 'default' && settings.bg !== DEFAULT_ACCENT ? ' is-picked' : ''}`}
                aria-label="Background Custom"
                title="Custom"
                defaultValue={DEFAULT_ACCENT}
                data-testid="bg-custom"
                onChange={(e) => {
                  const hex = e.currentTarget.value
                  e.currentTarget.value = DEFAULT_ACCENT
                  onChange({ bg: hex })
                }}
              />
              {/* Default: clears to the stylesheet's own surfaces. */}
              <button
                type="button"
                className={`accent-swatch accent-swatch--default${settings.bg === 'default' ? ' is-picked' : ''}`}
                aria-label="Background Default"
                title="Default"
                aria-pressed={settings.bg === 'default'}
                data-testid="bg-default"
                onClick={() => onChange({ bg: 'default' })}
              >
                <span
                  className="accent-swatch__fill accent-swatch__fill--default"
                  style={{ background: DEFAULT_SURFACE }}
                />
              </button>
              {/* Live preview: the app surface the current pick blends to
                  (the --bg-app value; the default row shows today's dark). */}
              <span
                className="accent-swatch__preview"
                data-testid="bg-preview"
                title="Current background"
                style={{
                  background: bgRootVars(settings.bg)?.['--bg-app'] ?? DEFAULT_SURFACE,
                  color: 'var(--text)',
                }}
              >
                Aa
              </span>
            </div>
          </>
        )}

        {/* The Shortcuts view itself (v2.2.0, #176): one row per registry
            action, grouped by the registry's group field. Each row shows
            the label and the current EFFECTIVE chord (display-normalized),
            a Change button opening the capture, and a per-row Reset (dead
            when the action is already on its default); Reset-all at the
            bottom clears the whole overrides map. Back or Escape returns
            one level — Escape inside a capture cancels the capture first
            (one level per press, the dialog's own pattern extended). */}
        {view === 'shortcuts' && (
          <>
            <button
              type="button"
              className="settings-nav-entry"
              data-testid="settings-back"
              onClick={() => setView('main')}
            >
              ← Back
            </button>
            <div className="settings-row" data-testid="shortcuts-section">
              <div className="settings-row__text">
                <span className="settings-row__label">Keyboard shortcuts</span>
                <span className="settings-row__description">
                  Every action's current binding. Rebinding changes the key,
                  never the modifier family — plain Ctrl+letter and bare keys
                  stay free for the terminal.
                </span>
              </div>
            </div>
            {shortcutGroups.map((group) => (
              <div key={group} className="shortcut-group">
                <span className="shortcut-group__header">{group}</span>
                {REGISTRY.filter((entry) => entry.group === group).map((entry) => {
                  const chord = effectiveShortcuts[entry.id]
                  const capturing = captureFor === entry.id
                  const overridden = settings.shortcuts[entry.id] != null
                  return (
                    <div
                      key={entry.id}
                      className={`shortcut-row${capturing ? ' is-capturing' : ''}`}
                      data-testid={`shortcut-row-${entry.id}`}
                    >
                      <span className="shortcut-row__label">{entry.label}</span>
                      {capturing && capturePop.mounted ? (
                        <input
                          className={`shortcut-capture${capturePop.closing ? ' is-closing' : ''}`}
                          data-testid="shortcut-capture"
                          type="text"
                          readOnly
                          aria-label={`Press the new shortcut for ${entry.label}`}
                          placeholder="Press the new shortcut… — Esc to cancel"
                          autoFocus
                          onKeyDown={handleCaptureKey}
                          onBlur={endCapture}
                        />
                      ) : (
                        <>
                          <kbd
                            className="shortcut-chord"
                            data-testid={`shortcut-chord-${entry.id}`}
                            title={chord}
                          >
                            {formatChordDisplay(chord, isMacosPlatform())}
                          </kbd>
                          <button
                            type="button"
                            className="btn-secondary"
                            data-testid={`shortcut-change-${entry.id}`}
                            onClick={() => {
                              setCaptureError(null)
                              setCaptureFor(entry.id)
                            }}
                          >
                            Change
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            data-testid={`shortcut-reset-${entry.id}`}
                            disabled={!overridden}
                            onClick={() => resetAction(entry.id)}
                          >
                            Reset
                          </button>
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
            {captureError != null && (
              <p className="settings-status settings-status--error" data-testid="shortcut-capture-error">
                {captureError}
              </p>
            )}
            <div className="settings-row">
              <div className="settings-row__text">
                <span className="settings-row__label">Reset all shortcuts</span>
                <span className="settings-row__description">
                  Clears every override; every action returns to its default
                  binding.
                </span>
              </div>
              <div className="settings-import">
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="shortcut-reset-all"
                  disabled={Object.keys(settings.shortcuts).length === 0}
                  onClick={() => onChange({ shortcuts: {} })}
                >
                  Reset all
                </button>
              </div>
            </div>
          </>
        )}

        {/* The footnote is ALWAYS the last line of the dialog — on the main
            page and inside both sub-views (2026-10-02, Adam). */}
        <div className="settings-footnote">
          Changes apply immediately and are saved to{' '}
          <button
            type="button"
            className="settings-footnote__path"
            title="Open settings.json in your default editor"
            onClick={onOpenSettingsFile}
          >
            settings.json
          </button>
          .
        </div>
      </div>
    </div>

      {/* The Core Session length dialog (#114): the default length is
          offered ("90m"), the CLI's own `<n>{s|m|h}` grammar parses
          locally, and the 24 h cap stays the DAEMON's refusal (it surfaces
          in the section, never silence). Escape/overlay/Cancel back out
          without starting anything. */}
      {sessionDialogPop.mounted && (
        <div
          className={`modal-overlay${sessionDialogPop.closing ? ' is-closing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label={sessionDialogMode === 'extend' ? 'Extend Core Session' : 'Core Session length'}
          data-testid="core-session-dialog"
          onClick={() => setSessionDialogOpen(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-card__header">
              <span className="modal-card__title">
                {sessionDialogMode === 'extend' ? 'Extend Core Session' : 'Core Session'}
              </span>
            </div>
            <div className="modal-card__message">
              {sessionDialogMode === 'extend'
                ? 'How much time should be added to the running session?'
                : 'How long should the machine stay awake? The session ends by itself — nothing to remember.'}
            </div>
            <input
              className="text-input"
              data-testid="core-session-duration"
              aria-label="Session length, e.g. 90m"
              placeholder="e.g. 90m"
              autoFocus
              value={sessionDuration}
              onChange={(e) => setSessionDuration(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  applySessionDialog()
                }
              }}
            />
            {sessionDialogError != null && (
              <p className="settings-status settings-status--error" data-testid="core-session-dialog-error">
                {sessionDialogError}
              </p>
            )}
            <div className="modal-card__actions">
              <button
                type="button"
                className="btn-secondary"
                data-testid="core-session-cancel"
                onClick={() => setSessionDialogOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                data-testid="core-session-apply"
                onClick={applySessionDialog}
              >
                {sessionDialogMode === 'extend' ? 'Add time' : 'Start session'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom shell command dialog (#77, fix round 2): opened by the
          picker's "Custom…" menu item. Escape/overlay/Cancel back out without
          changing anything; Use applies the command trimmed. */}
      {customDialogPop.mounted && (
        <div
          className={`modal-overlay${customDialogPop.closing ? ' is-closing' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-label="Custom shell command"
          data-testid="shell-custom-dialog"
          onClick={() => setCustomOpen(false)}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-card__header">
              <span className="modal-card__title">Custom shell command</span>
            </div>
            <div className="modal-card__message">
              Any command the list misses — arguments allowed. Quote paths that
              contain spaces.
            </div>
            <input
              className="text-input"
              data-testid="shell-custom-input"
              aria-label="Custom shell command"
              placeholder="e.g. wsl.exe ~"
              autoFocus
              value={customShell}
              onChange={(e) => setCustomShell(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const next = customShell.trim()
                  if (next !== '') {
                    setCustomOpen(false)
                    onChange({ defaultShell: next })
                  }
                }
              }}
            />
            <div className="modal-card__actions">
              <button
                type="button"
                className="btn-secondary"
                data-testid="shell-custom-cancel"
                onClick={() => setCustomOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                data-testid="shell-custom-apply"
                onClick={() => {
                  const next = customShell.trim()
                  if (next !== '') {
                    setCustomOpen(false)
                    onChange({ defaultShell: next })
                  }
                }}
              >
                Use
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// Re-export so WorkspaceShell's boot path can seed from defaults without a
// second import site; keeps the wire shape owned by one module.
export { defaultSettings }
