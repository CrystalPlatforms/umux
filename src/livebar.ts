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
/// verbatim — the Rust `LivebarRow` wire shape.
export type RenderedLivebarRow = {
  id: string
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

  constructor(hooks: LivebarHooks) {
    this.hooks = hooks
  }

  /// Fresh data from the main window (an agent transitioned, a row appeared,
  /// the segment config changed). Renders AND re-mirrors the menu (unless
  /// the resulting payload is byte-identical to the last push).
  update(rows: LivebarRowData[], segments: string[], now: number): void {
    this.rows = rows
    this.segments = segments
    const rendered = this.renderRows(now)
    this.hooks.render(rendered)
    this.pushMenu(rendered, segments)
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
      unread: row.unread,
      cells: renderLivebarCells({ ...row, now }, this.segments),
    }))
  }

  private pushMenu(rendered: RenderedLivebarRow[], segments: string[]): void {
    const payload: LivebarMenuRow[] = rendered.map((r) => ({
      id: r.id,
      unread: r.unread,
      cells: r.cells,
    }))
    const json = JSON.stringify({ rows: payload, segments })
    if (json === this.lastMenuJson) return
    this.lastMenuJson = json
    this.hooks.pushToMenu(payload, segments)
  }
}
