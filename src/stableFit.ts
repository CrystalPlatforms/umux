// stableFit — the device-pixel-quantized terminal fit (#143, "term bug 2").
//
// See stableFit.test.ts for the bug machine this defuses: a fractional-DPR
// browser's measured cell width drifts between reads by sub-pixel noise, and
// a css-px division turns that noise into WHOLE-COLUMN flaps (178↔180), each
// one a resize storm element that permanently desyncs Ink-based CLIs.
//
// Quantizing the cell to whole device pixels collapses the noise: all of the
// drift band rounds to one device value, so one box yields one grid, always.

export interface StableFit {
  cols: number
  rows: number
}

export function stableFit(
  boxW: number,
  boxH: number,
  cellW: number,
  cellH: number,
  dpr: number,
): StableFit | undefined {
  if (!(boxW > 0) || !(boxH > 0) || !(cellW > 0) || !(cellH > 0)) return undefined
  const ratio = dpr > 0 ? dpr : 1
  // Whole device pixels per cell — the quantization step that makes the
  // result immune to sub-pixel measurement noise.
  const devCellW = Math.max(1, Math.round(cellW * ratio))
  const devCellH = Math.max(1, Math.round(cellH * ratio))
  const cols = Math.max(2, Math.floor((boxW * ratio) / devCellW))
  const rows = Math.max(1, Math.floor((boxH * ratio) / devCellH))
  return { cols, rows }
}
