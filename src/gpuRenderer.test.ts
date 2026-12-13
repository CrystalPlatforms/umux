// canUseWebglRenderer contract tests (macOS black-screen regression).
//
// The decision must track the webview ENGINE, not the OS: Chromium-based
// webviews (Windows WebView2, and Edge/Chrome generally) present xterm's
// WebGL canvas correctly; Apple WebKit webviews (macOS WKWebView) and
// WebKitGTK (Linux) create the context but paint a black canvas
// (xtermjs/xterm.js#3575). Real UA strings from the wild, kept verbatim.

import { describe, it, expect } from 'vitest'
import { canUseWebglRenderer, rendererKind, terminalFontFamily } from './gpuRenderer'

describe('rendererKind', () => {
  it('keeps WebGL on Windows now that the resize desync is fixed at its root', () => {
    // History of this decision: WebGL-era crookedness (2026-12-10) turned out
    // to be the resize desync + repaint junk, fixed at the root (reconciliation
    // + legacy windowsPty + post-resize resync — probe-proven). The DOM detour
    // (2026-12-12/13) traded it for a WORSE defect: the DOM renderer's
    // letter-spacing compensation disagrees with the text engine under a
    // fractional DPR — painted advance measured ~6.9-7.0 css px vs the 7.2
    // grid step → progressive misregistration + a dead strip at the pane's
    // right edge (measured 46 px). The WebGL atlas clips glyphs INTO cells:
    // grid-consistent by construction, no compensation to drift.
    const webView2 =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0'
    expect(rendererKind(webView2)).toBe('webgl')
  })

  it('keeps WebGL for Chromium off Windows', () => {
    const macChrome =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/139.0.0.0 Safari/537.36'
    expect(rendererKind(macChrome)).toBe('webgl')
  })

  it('picks Canvas for the macOS WKWebView engine (black WebGL canvas + black DOM TUI frames)', () => {
    const wkWebView =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
      '(KHTML, like Gecko) Version/18.5 Safari/605.1.15'
    expect(rendererKind(wkWebView)).toBe('canvas')
  })

  it('picks Canvas for Linux WebKitGTK (same WebKit engine)', () => {
    const webkitGtk =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
      'Version/2.48.1 Safari/605.1.15'
    expect(rendererKind(webkitGtk)).toBe('canvas')
  })

  it('falls back to the DOM renderer for unknown engines', () => {
    expect(rendererKind('')).toBe('dom')
    expect(rendererKind('Mozilla/5.0 jsdom/25.0.1')).toBe('dom')
  })
})

describe('canUseWebglRenderer', () => {
  it('allows the Windows WebView2 engine (Chromium, includes Edg)', () => {
    const webView2 =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0'
    expect(canUseWebglRenderer(webView2)).toBe(true)
  })

  it('allows Chromium off Windows', () => {
    const macChrome =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/139.0.0.0 Safari/537.36'
    expect(canUseWebglRenderer(macChrome)).toBe(true)
  })

  it('blocks the macOS WKWebView engine (black canvas, xtermjs#3575)', () => {
    const wkWebView =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
      '(KHTML, like Gecko) Version/18.5 Safari/605.1.15'
    expect(canUseWebglRenderer(wkWebView)).toBe(false)
  })

  it('blocks Linux WebKitGTK (same WebKit engine, same failure mode)', () => {
    const webkitGtk =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
      'Version/2.48.1 Safari/605.1.15'
    expect(canUseWebglRenderer(webkitGtk)).toBe(false)
  })

  it('blocks unknown engines — safe default is the DOM renderer', () => {
    expect(canUseWebglRenderer('')).toBe(false)
    expect(canUseWebglRenderer('Mozilla/5.0 jsdom/25.0.1')).toBe(false)
  })
})

describe('terminalFontFamily (#143, the crooked-grid measurements)', () => {
  // The Windows cell-width measurement came out ~5% narrower than the real
  // glyph advance (7.28 vs ~7.7 px at fontSize 14), so the fit overcounted
  // columns and the grid drew squished/overlapped. The prime suspect is the
  // resolution of the generic `ui-monospace` keyword in WebView2: on current
  // Windows 11 it may map to Cascadia Mono (the new console default) instead
  // of Consolas — a DIFFERENT font than the one actually painting, with
  // different metrics. Windows pins a REAL font family first so the measured
  // font IS the painted font.
  it('pins Consolas first on Windows — no generic ui-monospace keyword', () => {
    const webView2 =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0'
    const stack = terminalFontFamily(webView2)
    expect(stack.split(',')[0].trim()).toBe("'Consolas'")
    expect(stack).not.toContain('ui-monospace')
    expect(stack).toContain('monospace')
  })

  it('keeps the keyword stack on macOS (ui-monospace = SF Mono in WKWebView)', () => {
    const wkWebView =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
      '(KHTML, like Gecko) Version/18.5 Safari/605.1.15'
    expect(terminalFontFamily(wkWebView).startsWith('ui-monospace')).toBe(true)
  })

  it('keeps the keyword stack on Linux', () => {
    const webkitGtk =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) ' +
      'Version/2.48.1 Safari/605.1.15'
    expect(terminalFontFamily(webkitGtk).startsWith('ui-monospace')).toBe(true)
  })
})
