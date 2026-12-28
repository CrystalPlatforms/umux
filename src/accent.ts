// accent — the global accent color's derivation (v2.1.0, #139).
//
// PURE: no DOM, no I/O — `accentRootVars` derives the four root custom
// properties a picked accent paints (--accent / --accent-soft / --accent-line
// / --on-accent) and `applyAccentVars` is the thin DOM applier the shell
// calls. `accent: 'default'` clears the inline overrides so the stylesheet's
// blue rules again (the shell passes document.documentElement, 'default' →
// all four removed — the CSS :root values stand again).
//
// The value model is the Rust settings_store's (v2.1.0 #139, plan decision
// 8): `'default'` (None in Rust) or a STRICT lowercase `#rrggbb` — strict on
// SET (the CLI/gateway gate lives beside the settings key mapping), junk
// coerces to `'default'` on LOAD (coerceSettings). Item colors keep
// precedence over the global accent with no per-component work: colored
// nodes already override via their local custom properties
// (--row-rail-color / --tab-strip-color), so item color > global accent >
// default blue is structurally in place.

import { isStrictAccentHex } from './settings'

/// The stylesheet's default blue (app.css :root --accent) — also the Custom
/// pickers' uncontrolled seed.
export const DEFAULT_ACCENT = '#6aa0ff'

/// The alphas the stylesheet paints the accent's companions at (app.css
/// :root --accent-soft / --accent-line); the picked accent lands at the
/// SAME alphas so a custom color reads exactly like the default blue did.
const SOFT_ALPHA = 0.14
const LINE_ALPHA = 0.55

/// #rrggbb → { r, g, b } (strict lowercase hex guaranteed by the caller).
function rgbOf(hex: string): { r: number; g: number; b: number } {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  }
}

/// The accent's companions as `rgba(r, g, b, a)` strings.
function rgbaOf(hex: string, alpha: number): string {
  const { r, g, b } = rgbOf(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/// The relative luminance of a strict #rrggbb (WCAG sRGB definition: the
/// channels linearized, then the 0.2126/0.7152/0.0722 mix). The pure half
/// of the --on-accent choice.
export function relativeLuminance(hex: string): number {
  const lin = (channel: number) => {
    const c = channel / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  const { r, g, b } = rgbOf(hex)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/// The luminance threshold splitting dark-on-accent from light-on-accent.
/// #6aa0ff (L ≈ 0.354) must keep TODAY'S dark --on-accent (#0b1020 — the
/// stylesheet's default, 7.3:1 against the blue), so the threshold sits just
/// under it; every palette entry lands on the readable side (the light
/// greens/amber/yellow go dark-on, the reds/blues/violets go light-on).
const ON_ACCENT_THRESHOLD = 0.35

/// The text/icon color on top of an accent fill: LIGHT accents get the
/// near-black ink (today's default), DARK accents get near-white.
export function onAccentFor(hex: string): string {
  return relativeLuminance(hex) > ON_ACCENT_THRESHOLD ? '#0b1020' : '#ffffff'
}

/// The four root custom properties a picked accent paints, or null for
/// `'default'` (clear the inline overrides — the stylesheet's blue rules
/// again). Junk never reaches here through the shell (coerceSettings), but
/// a non-strict hex derives nothing rather than painting a broken accent.
export function accentRootVars(
  accent: string,
): Record<string, string> | null {
  if (accent === 'default' || !isStrictAccentHex(accent)) return null
  return {
    '--accent': accent,
    '--accent-soft': rgbaOf(accent, SOFT_ALPHA),
    '--accent-line': rgbaOf(accent, LINE_ALPHA),
    '--on-accent': onAccentFor(accent),
  }
}

/// Apply (or clear) the accent on a DOM element's style — the shell's
/// effect calls this with document.documentElement on every settings.accent
/// change and once at boot. Removing the properties lets the stylesheet's
/// :root values stand again ('default').
export function applyAccentVars(
  root: CSSStyleDeclaration,
  accent: string,
): void {
  const vars = accentRootVars(accent)
  const painted = ['--accent', '--accent-soft', '--accent-line', '--on-accent']
  for (const name of painted) {
    const value = vars?.[name]
    if (value == null) root.removeProperty(name)
    else root.setProperty(name, value)
  }
}
