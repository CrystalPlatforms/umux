// livebar — the Livebar panel's brain (v2.0.0 / #181–#183, plan issue F6).
//
// Deliberately DOM-free and Tauri-free (the notificationBanner precedent):
// the page's glue (livebarEntry.ts) injects hooks that map these decisions
// onto the frameless panel window's DOM and the Tauri commands. What lives
// here:
//   - the row state (raw LivebarRowData from the main window's pushes) and
//     the ONE segment config;
//   - rendering through the shared pure renderer (livebarSegments.ts —
//     decision 8: one config drives panel + menu + preview);
//   - the MENU MIRROR push to `livebar_update` (the Rust side coalesces
//     bursts; THIS side dedupes identical snapshots so a 2s heartbeat that
//     changed nothing never churns the native menu);
//   - the local 1s tick that keeps `time-running` live without a round-trip
//     (render-only — a pure timer tick never re-pushes the menu).

import {
  renderLivebarCells,
  type LivebarCell,
  type LivebarMenuRow,
  type LivebarRowData,
} from './livebarSegments'

/// One rendered row: the panel draws from it, the menu mirror pushes it
/// verbatim — the Rust `LivebarRow` wire shape. `status` rides both ways:
/// the panel and the popover render the state dot + status coloring from it.
export type RenderedLivebarRow = {
  id: string
  status: LivebarRowData['status']
  unread: boolean
  cells: LivebarCell[]
}

/// The controller's output surface, injected by the page glue. Tests record
/// the calls instead of touching a DOM.
export type LivebarHooks = {
  /// Draw these rows (the full list replaces whatever is on screen).
  render(rows: RenderedLivebarRow[]): void
  /// Mirror the rows + config into the native tray menu (`livebar_update`).
  pushToMenu(rows: LivebarMenuRow[], segments: string[]): void
}

export class LivebarPanel {
  private readonly hooks: LivebarHooks
  private rows: LivebarRowData[] = []
  private segments: string[] = []
  // The last payload handed to pushToMenu, as its wire JSON — the dedupe key.
  private lastMenuJson: string | null = null
  // The DATA key (rows minus their per-push `now` stamp + the config): when
  // only a heartbeat moved `now`, the menu payload renders at the SAME
  // frozen moment, so an unchanged agent stream never churns the native
  // menu — the mirror updates when the STREAM does, not per heartbeat.
  private lastDataKey: string | null = null
  private menuNow = 0

  constructor(hooks: LivebarHooks) {
    this.hooks = hooks
  }

  /// Fresh data from the main window (an agent transitioned, a row appeared,
  /// the segment config changed — or just a heartbeat that moved `now`).
  /// Renders at `now` AND re-mirrors the menu (unless the resulting payload
  /// is byte-identical to the last push — a heartbeat that changed nothing
  /// is a no-op for the tray).
  update(rows: LivebarRowData[], segments: string[], now: number): void {
    const dataKey = JSON.stringify([
      rows.map((r) => ({ ...r, now: 0 })),
      segments,
    ])
    if (dataKey !== this.lastDataKey) {
      this.lastDataKey = dataKey
      this.menuNow = now
    }
    this.rows = rows
    this.segments = segments
    this.hooks.render(this.renderRows(now))
    this.pushMenu(segments)
  }

  /// The local second-tick: re-render ONLY (the clock moved; the row data
  /// did not). A pure timer tick must not churn the native menu.
  tick(now: number): void {
    this.hooks.render(this.renderRows(now))
  }

  /// The row data as rendered right now — the jump handler needs the cells
  /// (and the page's click path needs nothing beyond the panel id, which the
  /// DOM carries). `now` overrides each row's push-time stamp so the local
  /// tick advances `time-running` without new data.
  renderRows(now: number): RenderedLivebarRow[] {
    return this.rows.map((row) => ({
      id: row.panelId,
      status: row.status,
      unread: row.unread,
      cells: renderLivebarCells({ ...row, now }, this.segments),
    }))
  }

  /// The menu payload renders at the FROZEN `menuNow` (the last real data
  /// change): identical heartbeats then produce an identical wire JSON and
  /// the dedupe below keeps the native menu quiet. The panel is the ticking
  /// surface; the menu is the snapshot mirror.
  private pushMenu(segments: string[]): void {
    const payload: LivebarMenuRow[] = this.rows.map((row) => ({
      id: row.panelId,
      status: row.status,
      unread: row.unread,
      cells: renderLivebarCells({ ...row, now: this.menuNow }, this.segments),
    }))
    const json = JSON.stringify({ rows: payload, segments })
    if (json === this.lastMenuJson) return
    this.lastMenuJson = json
    this.hooks.pushToMenu(payload, segments)
  }
}
