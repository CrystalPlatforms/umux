// stableFit — the device-pixel-quantized terminal fit (#143, "term bug 2").
//
// The bug machine, assembled from live telemetry (`cell=7.20x17.60 dpr=1.25`):
// the browser's measured cell width DRIFTS between reads (7.28 ↔ 7.20 css px —
// device-pixel snapping noise at a fractional DPR), so FitAddon's
// floor(box / cell) FLAPPED the grid between 178 and 180 columns. Every flap
// fires a resize; the boot storm of near-identical resizes breaks Ink-based
// CLIs (Claude Code) — their cursor bookkeeping desyncs permanently and the
// pane draws crooked from then on. Only CLIs that re-read the size every
// frame survived, which is why "only claude agents" showed the bug.
//
// The fix: quantize the cell to WHOLE DEVICE PIXELS before dividing. 7.20 and
// 7.28 css px are both 9.0–9.1 device px at dpr 1.25 — both round to 9 — so
// the same box always yields the SAME column count and the flap cannot exist.
// A sub-pixel misestimate costs a strip of at most one device pixel at the
// pane edge; a flapping grid costs a broken Claude Code.

import { describe, expect, it } from 'vitest'
import { stableFit } from './stableFit'

describe('stableFit (#143)', () => {
  it('is immune to the sub-pixel cell drift that flapped 178↔180', () => {
    // The two measurements the live pane actually produced, same box:
    const a = stableFit(1296, 744, 7.2, 17.6, 1.25)
    const b = stableFit(1296, 744, 7.28, 17.6, 1.25)
    expect(a).toEqual({ cols: 180, rows: 42 })
    expect(b).toEqual(a) // THE contract: drift must not change the grid
  })

  it('divides device pixels by device pixels', () => {
    // 1296 css × 1.25 = 1620 device px; cell 7.2 × 1.25 = 9.0 → 180 columns.
    // 744 css × 1.25 = 930 device px; row 17.6 × 1.25 = 22 → 42 rows.
    expect(stableFit(1296, 744, 7.2, 17.6, 1.25)).toEqual({ cols: 180, rows: 42 })
    expect(stableFit(1000, 744, 7.2, 17.6, 1.25)).toEqual({ cols: 138, rows: 42 })
  })

  it('returns nothing for a container without layout (hidden workspace)', () => {
    expect(stableFit(0, 0, 7.2, 17.6, 1.25)).toBeUndefined()
  })

  it('keeps the sane minimums for degenerate boxes', () => {
    expect(stableFit(3, 5, 7.2, 17.6, 1.25)).toEqual({ cols: 2, rows: 1 })
  })

  it('survives a dpr of 1 (no fractional scaling)', () => {
    // 1000 css × 1 = 1000 device px; cell 7.7 × 1 = 7.7 → round 8 → 125 cols.
    // 500 css; row 17.6 → round 18 → 27 rows.
    expect(stableFit(1000, 500, 7.7, 17.6, 1)).toEqual({ cols: 125, rows: 27 })
  })
})
