// accent — unit suite (v2.1.0, #139).
//
// The accent derivation is PURE (no DOM, no I/O): `accentRootVars` derives
// the four root custom properties a picked accent paints, `applyAccentVars`
// is the thin DOM applier, `relativeLuminance`/`onAccentFor` carry the
// WCAG sRGB math behind the --on-accent choice. Contracts pinned here:
//
//  - The DEFAULT blue #6aa0ff must keep TODAY'S dark --on-accent (#0b1020,
//    the stylesheet's default): its luminance sits just above the 0.35
//    threshold, and the threshold test pins that position — a threshold
//    move flips the default button text to white and breaks the stylesheet.
//  - Every accent companion lands at the SAME alphas the stylesheet paints
//    at (soft .14, line .55), so a custom color reads exactly like the
//    default blue did.
//  - 'default' (and any non-strict hex — junk never paints) derives NOTHING:
//    null from accentRootVars, and applyAccentVars REMOVES the four
//    properties so the stylesheet's :root values stand again.

import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ACCENT,
  accentRootVars,
  applyAccentVars,
  onAccentFor,
  relativeLuminance,
} from './accent'

describe('relativeLuminance (WCAG sRGB)', () => {
  it('black is 0 and white is 1', () => {
    expect(relativeLuminance('#000000')).toBe(0)
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5)
  })

  it('computes the linearized 0.2126/0.7152/0.0722 mix', () => {
    // #ff0000: the red channel linearized alone → 0.2126.
    expect(relativeLuminance('#ff0000')).toBeCloseTo(0.2126, 4)
    // #00ff00: the green channel dominates → 0.7152.
    expect(relativeLuminance('#00ff00')).toBeCloseTo(0.7152, 4)
    // #0000ff: the blue channel alone → 0.0722.
    expect(relativeLuminance('#0000ff')).toBeCloseTo(0.0722, 4)
  })

  it('places the default blue just ABOVE the 0.35 threshold (the default keeps dark ink)', () => {
    // The threshold sits JUST UNDER the blue's luminance — pin both facts,
    // so a threshold retune that flips the default's ink breaks HERE.
    expect(relativeLuminance(DEFAULT_ACCENT)).toBeGreaterThan(0.35)
    expect(onAccentFor(DEFAULT_ACCENT)).toBe('#0b1020')
  })
})

describe('onAccentFor (the luminance threshold)', () => {
  it('light accents get the near-black ink (today\'s default reading)', () => {
    expect(onAccentFor('#eab308')).toBe('#0b1020') // yellow — light green/amber family
    expect(onAccentFor('#4ade80')).toBe('#0b1020') // light green
  })

  it('dark accents get near-white ink', () => {
    expect(onAccentFor('#7f1d1d')).toBe('#ffffff') // dark red
    expect(onAccentFor('#111111')).toBe('#ffffff') // near-black
  })
})

describe('accentRootVars (the four derived properties)', () => {
  it('derives accent, soft @ .14, line @ .55 and the luminance-chosen on-accent', () => {
    expect(accentRootVars('#ff8800')).toEqual({
      '--accent': '#ff8800',
      '--accent-soft': 'rgba(255, 136, 0, 0.14)',
      '--accent-line': 'rgba(255, 136, 0, 0.55)',
      '--on-accent': '#0b1020', // #ff8800 reads light → dark ink
    })
    // A dark custom flips the ink to near-white.
    expect(accentRootVars('#111111')!['--on-accent']).toBe('#ffffff')
  })

  it("'default' derives nothing (null)", () => {
    expect(accentRootVars('default')).toBeNull()
  })

  it('a non-strict hex derives nothing rather than painting a broken accent', () => {
    expect(accentRootVars('#FF8800')).toBeNull() // uppercase never reaches the picker…
    expect(accentRootVars('#ff88')).toBeNull() // …but the pure gate refuses it too
    expect(accentRootVars('not-a-color')).toBeNull()
    expect(accentRootVars('')).toBeNull()
  })
})

describe('applyAccentVars (the DOM applier)', () => {
  it('sets the four properties on the element style', () => {
    const style = document.createElement('div').style
    applyAccentVars(style, '#ff8800')
    expect(style.getPropertyValue('--accent')).toBe('#ff8800')
    expect(style.getPropertyValue('--accent-soft')).toBe('rgba(255, 136, 0, 0.14)')
    expect(style.getPropertyValue('--accent-line')).toBe('rgba(255, 136, 0, 0.55)')
    expect(style.getPropertyValue('--on-accent')).toBe('#0b1020')
  })

  it("'default' REMOVES all four so the stylesheet's :root values stand again", () => {
    const style = document.createElement('div').style
    applyAccentVars(style, '#ff8800')
    expect(style.getPropertyValue('--accent')).toBe('#ff8800')

    applyAccentVars(style, 'default')
    for (const name of ['--accent', '--accent-soft', '--accent-line', '--on-accent']) {
      expect(style.getPropertyValue(name)).toBe('')
    }
  })

  it('a previously painted junk value clears the same way (never half-painted)', () => {
    const style = document.documentElement.style
    try {
      applyAccentVars(style, '#ff8800')
      applyAccentVars(style, '#FF8800') // non-strict → derives nothing → remove
      expect(style.getPropertyValue('--accent')).toBe('')
    } finally {
      applyAccentVars(style, 'default')
    }
  })
})
