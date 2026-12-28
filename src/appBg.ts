// appBg — the Background setting's derivation (v2.1.0 PO round 3, #166).
//
// PURE: no DOM, no I/O — `bgRootVars` derives the surface overrides a picked
// background paints and `applyBgVars` is the thin DOM applier the shell
// calls, the exact pattern accent.ts established for the accent. `bg:
// 'default'` clears the inline overrides so the stylesheet's :root values
// stand again (the shell passes document.documentElement, 'default' → all
// removed — today's dark look, byte-identical).
//
// The value model is the Rust settings_store's (the accent's own, #139):
// `'default'` (None in Rust) or a STRICT lowercase `#rrggbb` — strict on SET
// (the CLI/gateway gate beside the settings key mapping), junk coerces to
// `'default'` on LOAD (coerceSettings).
//
// DELIBERATE: the derivation overrides the EXISTING `--bg-*` surface family
// (--bg-app / --bg-sidebar / --bg-sidebar-hover / --bg-sidebar-active /
// --bg-elevated / --bg-input) instead of minting a parallel --app-bg-* set —
// every rule in app.css already paints through those tokens (window, top
// bar, sidebar, tab bar, hovers, wells, elevated sheets), so the tint
// reaches every surface with zero CSS edits and can never drift from a
// surface someone forgot to re-token. The terminal keeps its own
// --bg-terminal #000 (the pure-black rule stands).
//
// The tint is a BLEND, not an overlay: each surface color mixes toward the
// picked color at one low alpha (the accent-soft neighborhood, kept under
// the accent's 0.14 — big surfaces must read warmed, never colored). One
// alpha for the whole family preserves the surfaces' relative steps (hover
// stays lighter than rest, wells stay darker), so the hierarchy survives
// any pick — blade green, blade red, anything.

import { isStrictAccentHex } from './settings'

/// The stylesheet's surface family (app.css :root) — the values 'default'
/// restores by removing the inline overrides.
const SURFACE_BASE: Record<string, string> = {
  '--bg-app': '#111317',
  '--bg-sidebar': '#171a21',
  '--bg-sidebar-hover': '#1f232c',
  '--bg-sidebar-active': '#232a36',
  '--bg-elevated': '#1c2029',
  '--bg-input': '#0f1116',
}

/// The default app surface (--bg-app) — the Settings Background preview's
/// 'default' swatch and the palette-Default button's fill.
export const DEFAULT_BG_APP = SURFACE_BASE['--bg-app']

/// The blend strength — the "blade" dial. Low on purpose: a large surface at
/// this alpha shows the picked hue as a pale cast, not a paint job (the
/// accent-soft pattern: the companion alphas, not the fill).
const TINT_ALPHA = 0.1

/// #rrggbb → { r, g, b } (strict lowercase hex guaranteed by the caller).
function rgbOf(hex: string): { r: number; g: number; b: number } {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  }
}

/// Blend `base` toward `tint` at `alpha` (per channel, sRGB lerp — the same
/// math a CSS color-mix would do) as an `#rrggbb` string.
function mixHex(base: string, tint: { r: number; g: number; b: number }, alpha: number): string {
  const b = rgbOf(base)
  const ch = (x: number, y: number) => Math.round(x * (1 - alpha) + y * alpha)
  const to2 = (n: number) => n.toString(16).padStart(2, '0')
  return `#${to2(ch(b.r, tint.r))}${to2(ch(b.g, tint.g))}${to2(ch(b.b, tint.b))}`
}

/// The surface overrides a picked background paints, or null for `'default'`
/// (clear the inline overrides — the stylesheet's own values again). Junk
/// never reaches here through the shell (coerceSettings), but a non-strict
/// hex derives nothing rather than painting a broken wash.
export function bgRootVars(bg: string): Record<string, string> | null {
  if (bg === 'default' || !isStrictAccentHex(bg)) return null
  const tint = rgbOf(bg)
  const out: Record<string, string> = {}
  for (const [name, base] of Object.entries(SURFACE_BASE)) {
    out[name] = mixHex(base, tint, TINT_ALPHA)
  }
  return out
}

/// Apply (or clear) the background tint on a DOM element's style — the
/// shell's effect calls this with document.documentElement on every
/// settings.bg change and once at boot. Removing the properties lets the
/// stylesheet's :root values stand again ('default').
export function applyBgVars(root: CSSStyleDeclaration, bg: string): void {
  const vars = bgRootVars(bg)
  for (const name of Object.keys(SURFACE_BASE)) {
    const value = vars?.[name]
    if (value == null) root.removeProperty(name)
    else root.setProperty(name, value)
  }
}
