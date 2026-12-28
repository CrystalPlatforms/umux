// livebarEntry — glue for the umux Livebar panel window (v2.0.0 / #181–#183).
//
// The frameless livebar window (Rust: livebar.rs) loads this page ONCE at
// its first show. The page's whole job:
//   - receive the main window's `livebar_rows` pushes (raw row data + the
//     ONE segment config) and render them through the shared controller
//     (livebar.ts → livebarSegments.ts, decision 8's single renderer);
//   - mirror the rows + config into the native tray menu (`livebar_update`,
//     B2's command — the Rust side coalesces bursts);
//   - a row click emits the SAME payload a tray-menu agent item emits
//     (`livebar_menu_click` { kind: 'agent', panelId }), then hides the
//     panel — the main window's single listener opens itself if closed and
//     lands on the agent (F2's navigator);
//   - Esc and an outside click (window blur) close the panel
//     (`livebar_hide_panel`);
//   - a 1s local tick keeps `time-running` live without a round-trip.
//
// NOT tested here (unit suite): this file is the thin DOM/Tauri adapter —
// the decisions live in livebar.ts and are tested there.

import { emit, listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LivebarPanel, type RenderedLivebarRow } from './livebar'
import type { LivebarRowData } from './livebarSegments'
// The global accent rides every rows push (v2.1.0 PO round, #166): the
// page's inline styles read var(--accent, #6aa0ff), so the panel follows
// the picked accent with no restart. 'default' (and junk) removes the
// override — applyAccentVars' contract, the stylesheet fallback stands.
import { applyAccentVars } from './accent'

const listEl = document.getElementById('livebar-rows') as HTMLElement

const controller = new LivebarPanel({
  render(rows) {
    renderRows(rows)
  },
  pushToMenu(rows, segments) {
    void invoke('livebar_update', { rows, segments }).catch((e) =>
      console.error('livebar_update failed:', e),
    )
  },
})

// Draw the full row list (the controller always hands the complete set).
// Zero agents redraws the #153 hint — an empty livebar is a correct state,
// not an error; the first real row replaces it (the static copy in
// livebar.html covers the pre-script moment).
function renderRows(rows: RenderedLivebarRow[]): void {
  listEl.textContent = ''
  if (rows.length === 0) {
    const empty = document.createElement('li')
    empty.className = 'livebar-empty'
    empty.textContent = 'No agents running'
    listEl.appendChild(empty)
    return
  }
  for (const row of rows) {
    const li = document.createElement('li')
    li.className = row.unread ? 'livebar-row is-unread' : 'livebar-row'
    li.dataset.panelId = row.id
    li.setAttribute('role', 'button')
    li.tabIndex = 0
    // The status dot leads the row (the app chip look — PO 2026-12-19):
    // working = pulsing amber, needs-attention = static blue, idle = gray.
    const dot = document.createElement('span')
    dot.className = `livebar-dot livebar-dot--${row.status}`
    dot.setAttribute('aria-hidden', 'true')
    dot.textContent = '●'
    li.appendChild(dot)
    let visible = 0
    for (const cell of row.cells) {
      // Blank cells render nothing (no folder / no git / the unread marker
      // segment) — the same rule the menu label's join applies.
      if (cell.text === '') continue
      visible += 1
      const span = document.createElement('span')
      span.className = `livebar-cell livebar-cell--${cell.segment}`
      // The status text wears its state color (needs-attention = accent,
      // like the chips' semibold blue); other cells keep their tier colors.
      if (cell.segment === 'agent-status' && row.status !== 'idle') {
        span.classList.add(`is-${row.status}`)
      }
      span.textContent = cell.text
      li.appendChild(span)
    }
    // A row whose config yields nothing still gets a label (the menu falls
    // back to "Agent" — the panel mirrors with a bare word).
    if (visible === 0) {
      const span = document.createElement('span')
      span.className = 'livebar-cell'
      span.textContent = 'Agent'
      li.appendChild(span)
    }
    listEl.appendChild(li)
  }
}

// Validate + apply one push (our own main window's shape; junk never
// crashes the panel).
function applyPayload(payload: unknown): void {
  if (typeof payload !== 'object' || payload == null) return
  const p = payload as { rows?: unknown; segments?: unknown; accent?: unknown }
  if (!Array.isArray(p.rows) || !Array.isArray(p.segments)) return
  // The accent first (independent of the rows' shape): a strict hex paints,
  // 'default' and junk clear back to the page's fallback blue.
  if (typeof p.accent === 'string') {
    applyAccentVars(document.documentElement.style, p.accent)
  }
  const rows: LivebarRowData[] = []
  for (const raw of p.rows) {
    if (typeof raw !== 'object' || raw == null) continue
    const r = raw as Partial<LivebarRowData>
    if (typeof r.panelId !== 'string' || r.panelId === '') continue
    rows.push({
      panelId: r.panelId,
      status: r.status === 'working' || r.status === 'needs-attention' ? r.status : 'idle',
      agentType: typeof r.agentType === 'string' ? r.agentType : null,
      workspace: typeof r.workspace === 'string' ? r.workspace : '',
      tab: typeof r.tab === 'string' ? r.tab : '',
      folder: typeof r.folder === 'string' ? r.folder : null,
      branch: typeof r.branch === 'string' ? r.branch : null,
      worktree: typeof r.worktree === 'string' ? r.worktree : null,
      unread: r.unread === true,
      detectedAt: typeof r.detectedAt === 'number' ? r.detectedAt : 0,
      now: typeof r.now === 'number' ? r.now : 0,
    })
  }
  const segments = p.segments.filter((s): s is string => typeof s === 'string')
  if (segments.length === 0) return
  controller.update(rows, segments, Date.now())
}

// The rows push (the main window's 2s heartbeat + every change). A refused
// listener is diagnosable from the console alone — never a silent void.
void listen<unknown>('livebar_rows', (event) => {
  applyPayload(event.payload)
}).catch((e) => console.error('livebar_rows listener failed:', e))

// A tray-menu agent item click reaches the panel too (Rust emits globally):
// the main window handles the jump — this side only closes the popover.
void listen<{ kind?: string }>('livebar_menu_click', (event) => {
  if (event.payload?.kind === 'agent') void invoke('livebar_hide_panel')
}).catch((e) => console.error('livebar_menu_click listener failed:', e))

// A row click = the menu item's payload out, then close. The main window's
// listener opens itself first if it was closed, then lands on the agent.
listEl.addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest('.livebar-row')
  const panelId = row?.getAttribute('data-panel-id')
  if (panelId == null || panelId === '') return
  void emit('livebar_menu_click', { kind: 'agent', panelId })
  void invoke('livebar_hide_panel')
})

// Esc closes (F6's AC). The frameless window holds focus while shown, so a
// plain window keydown sees it.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return
  void invoke('livebar_hide_panel')
})

// An outside click closes: the window loses focus (blur) — the popover
// convention. Hiding an already-hidden panel is a harmless Rust no-op.
window.addEventListener('blur', () => {
  void invoke('livebar_hide_panel')
})

// The local timer tick: `time-running` stays live between pushes.
window.setInterval(() => {
  controller.tick(Date.now())
}, 1000)

// The resize grip (#153): the window is frameless, so the OS edge
// hit-tests never reach it through the webview on Windows — this thin
// corner handle hands the gesture to the native resize drag instead.
// The press must not leak into the row-click handler beneath, and a
// refused drag (missing capability) is diagnosable from the console alone.
const gripEl = document.getElementById('livebar-resize-grip')
gripEl?.addEventListener('pointerdown', (e) => {
  e.stopPropagation()
  e.preventDefault()
  getCurrentWindow()
    .startResizeDragging('SouthEast')
    .catch((err) => console.error('startResizeDragging failed:', err))
})
gripEl?.addEventListener('click', (e) => e.stopPropagation())
