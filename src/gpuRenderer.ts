// Renderer gate for TerminalSurface (perf audit 2026-09-05 follow-up,
// macOS black-screen regression 2026-09-07, TUI-black follow-up 2026-09-07,
// #143 follow-ups 2026-12-12/13: DOM detour REVERTED, Windows back on WebGL).
//
// The decision tracks the webview ENGINE, not the OS:
//   - Chromium (Windows WebView2, Edge/Chrome): WebGL. The 2026-12-12/13 DOM
//     detour is REVERTED with pixel measurements: the DOM renderer's
//     letter-spacing compensation (cell.width − measured 'W') disagrees with
//     the text engine's own snapping under a fractional DPR — painted advance
//     ~6.9-7.0 css px against the 7.2 grid step — progressive
//     misregistration and a dead strip at the pane's right edge (46 px
//     measured on the PO's screenshot). The WebGL atlas clips glyphs INTO
//     cells, so painted advance == grid step by construction. The original
//     WebGL-era crookedness (the reason for the detour) was NOT the renderer:
//     it was the resize desync — Node children freezing their spawn width —
//     fixed at the root since (reconciliation, legacy windowsPty,
//     post-resize Ctrl+L resync, device-quantized stable fit).
//   - Apple WebKit (macOS WKWebView) and WebKitGTK (Linux): the WebGL context
//     creates "successfully" but presents a BLACK canvas
//     (xtermjs/xterm.js#3575) — so WebGL is out. The DOM renderer there has a
//     worse sibling failure: under a full-screen TUI's rapid frame stream the
//     panel goes black while the rows' text still sits in the DOM (issue #75 —
//     verified by per-panel DOM probes: content present, screen black). The
//     CANVAS renderer (xterm's own 2D-canvas renderer) draws the viewport as
//     one opaque layer per frame — a compositing path WebKit has shipped for
//     decades — so WebKit engines get the canvas renderer, with the DOM
//     renderer as the last fallback.
//
// Pure and trivially testable: a user-agent string in, a decision out.

export type RendererKind = 'webgl' | 'canvas' | 'dom'

// Chromium announces itself as "Chrome" (WebView2 and Edge both embed it;
// Edge's UA additionally carries "Edg"). WebKit UAs — macOS WKWebView and
// Linux WebKitGTK alike — carry "Version/… Safari/…" and never mention Chrome.
export function rendererKind(userAgent: string): RendererKind {
  if (userAgent.includes('Chrome')) return 'webgl'
  if (userAgent.includes('AppleWebKit')) return 'canvas'
  return 'dom'
}

/** Back-compat wrapper: whether the WebGL renderer may be used at all. */
export function canUseWebglRenderer(userAgent: string): boolean {
  return rendererKind(userAgent) === 'webgl'
}

// The terminal mono stack per host (#143, the crooked-grid measurements).
//
// macOS keeps the 2026-09-07 stack (`ui-monospace` = SF Mono in WKWebView —
// see TerminalSurface). Linux keeps it too (WebKitGTK falls through to
// DejaVu Sans Mono). WINDOWS pins a REAL family first: the generic
// `ui-monospace` keyword resolves in WebView2 to whatever Chromium currently
// considers the system console font — on Windows 11 that drifted to Cascadia
// Mono — so the font xterm MEASURED was no longer the font that PAINTED, the
// cell width came out ~5% narrower than the real glyph advance, and the fit
// overcounted columns into a squished, overlapping grid. A concrete family
// cannot drift: Consolas ships on every supported Windows.
export function terminalFontFamily(userAgent: string): string {
  if (userAgent.includes('Windows NT')) {
    return "'Consolas', 'Cascadia Mono', 'Courier New', monospace"
  }
  return "ui-monospace, Menlo, Consolas, 'DejaVu Sans Mono', monospace"
}
