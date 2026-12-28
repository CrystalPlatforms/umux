// appBg — unit suite (v2.1.0 PO round 3, ref #166).
//
// The Background derivation is PURE (no DOM of its own): `bgRootVars` derives
// the six `--bg-*` surface overrides a picked background paints and
// `applyBgVars` is the thin DOM applier — the accent.ts pattern. Contracts
// pinned here:
//
//  - The override family is the EXISTING --bg-* surface tokens (app / sidebar
//    / sidebar-hover / sidebar-active / elevated / input), so every CSS rule
//    keeps painting through them and the tint can never drift from a surface
//    someone forgot to re-token. --bg-terminal is NOT in the family: the
//    terminal keeps its pure black.
//  - The tint is a BLEND at ONE low alpha (0.10) toward the pick — a warmed
//    cast, never a paint job — and one alpha for the whole family keeps the
//    surfaces' relative steps (hover stays lighter than rest, wells darker).
//  - 'default' (and any non-strict hex — junk never paints) derives NOTHING:
//    null from bgRootVars, and applyBgVars REMOVES the six properties so the
//    stylesheet's :root values stand again (today's dark look, byte-identical).

import { describe, expect, it } from 'vitest'
import { DEFAULT_BG_APP, applyBgVars, bgRootVars } from './appBg'

const SURFACE_TOKENS = [
  '--bg-app',
  '--bg-sidebar',
  '--bg-sidebar-hover',
  '--bg-sidebar-active',
  '--bg-elevated',
  '--bg-input',
]

describe('bgRootVars (the surface family overrides)', () => {
  it("'default' derives nothing (null — the stylesheet's own values stand)", () => {
    expect(bgRootVars('default')).toBeNull()
  })

  it('a non-strict hex derives nothing rather than painting a broken wash', () => {
    expect(bgRootVars('#FF8800')).toBeNull() // uppercase never reaches the picker…
    expect(bgRootVars('#ff88')).toBeNull() // …but the pure gate refuses it too
    expect(bgRootVars('not-a-color')).toBeNull()
    expect(bgRootVars('')).toBeNull()
  })

  it('a strict hex paints the WHOLE surface family — the terminal NOT included', () => {
    const vars = bgRootVars('#ff0000')
    expect(vars).not.toBeNull()
    for (const name of SURFACE_TOKENS) {
      expect(vars![name], name).toMatch(/^#[0-9a-f]{6}$/)
    }
    expect(Object.keys(vars!)).not.toContain('--bg-terminal') // the pure-black rule stands
  })

  it('the blend is a 0.10 mix TOWARD the pick, not a paint (app surface pinned)', () => {
    // --bg-app #111317 blended toward #ff0000 at 0.10: r 17·0.9 + 255·0.1 → 41
    // (0x29), g 19·0.9 → 17 (0x11), b 23·0.9 → 21 (0x15).
    expect(bgRootVars('#ff0000')!['--bg-app']).toBe('#291115')
  })

  it('one alpha keeps the family’s relative steps (hover lighter than rest, wells darker)', () => {
    const vars = bgRootVars('#ff0000')!
    const weight = (hex: string) =>
      parseInt(hex.slice(1, 3), 16) +
      parseInt(hex.slice(3, 5), 16) +
      parseInt(hex.slice(5, 7), 16)
    expect(weight(vars['--bg-sidebar-hover'])).toBeGreaterThan(weight(vars['--bg-sidebar']))
    expect(weight(vars['--bg-input'])).toBeLessThan(weight(vars['--bg-app']))
  })
})

describe('applyBgVars (the DOM applier)', () => {
  it('sets the six properties on the element style', () => {
    const style = document.createElement('div').style
    applyBgVars(style, '#123456')
    const vars = bgRootVars('#123456')!
    for (const name of SURFACE_TOKENS) {
      expect(style.getPropertyValue(name), name).toBe(vars[name])
    }
  })

  it("'default' REMOVES all six so the stylesheet's :root values stand again", () => {
    const style = document.createElement('div').style
    applyBgVars(style, '#123456')
    expect(style.getPropertyValue('--bg-app')).not.toBe('')

    applyBgVars(style, 'default')
    for (const name of SURFACE_TOKENS) {
      expect(style.getPropertyValue(name)).toBe('')
    }
  })

  it('a previously painted junk value clears the same way (never half-painted)', () => {
    const style = document.documentElement.style
    try {
      applyBgVars(style, '#123456')
      applyBgVars(style, '#NOPE') // non-strict → derives nothing → remove
      expect(style.getPropertyValue('--bg-app')).toBe('')
    } finally {
      applyBgVars(style, 'default')
    }
  })
})

describe('DEFAULT_BG_APP', () => {
  it('is the stylesheet’s own --bg-app (the Settings default swatch’s fill)', () => {
    expect(DEFAULT_BG_APP).toBe('#111317')
  })
})
