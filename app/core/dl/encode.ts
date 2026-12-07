/**
 * 16-bit encoding of the output (Ver2 `encode` in getCitiesMapWorker.ts, with the upper end clamped too):
 * base = adjToMin ? min : baseLevel; scale by type (manual: vertScale; limit: vertScale unless the range would
 * exceed elevationScale; maximize: fill elevationScale); h = round((v − base) × scale / (elevationScale / 65535)),
 * clamped to 0..65535. Bytes are big-endian (RAW as is; the PNG encoder takes the same bytes).
 */
import type { HeightCalcType } from '~/types/types'

export interface EncodeSettings {
  type: HeightCalcType
  baseLevel: number
  adjToMin: boolean
  vertScale: number
  elevationScale: number
}

export const encodeTransform = (s: EncodeSettings, min: number, max: number) => {
  const base = s.adjToMin ? min : s.baseLevel
  const range = max - base
  let scale: number
  if (s.type === 'limit') scale = range * s.vertScale > s.elevationScale ? s.elevationScale / range : s.vertScale
  else if (s.type === 'maximize') scale = s.elevationScale / range
  else scale = s.vertScale
  const unit = s.elevationScale / 65535
  return { base, factor: scale / unit }
}

/** Write heights as 16-bit big-endian into out, starting at sample `offset` */
export const encodeRow = (heights: Float32Array, out: Uint8Array, offset: number, t: { base: number, factor: number }) => {
  for (let i = 0; i < heights.length; i++) {
    const h = Math.min(Math.max(Math.round((heights[i]! - t.base) * t.factor), 0), 65535)
    const o = (offset + i) * 2
    out[o] = h >> 8
    out[o + 1] = h & 255
  }
}

/** What the encoding cuts off for a height range: heights above `top` (16-bit overflow), below `base` (written as 0) */
export interface EncodeFit {
  /** Highest height that fits (m), when the highest point is above it */
  over?: { top: number }
  /** Base level (m), when the lowest point is below it */
  under?: { base: number }
}

/** Half a 16-bit step of tolerance, so that rounding alone is not reported */
const FIT_TOLERANCE = 0.5

/** Does a height range fit the 16-bit range with these settings (the same transform as encodeRow) */
export const encodeFit = (s: EncodeSettings, min: number, max: number): EncodeFit => {
  const t = encodeTransform(s, min, max)
  const fit: EncodeFit = {}
  if (!Number.isFinite(t.factor) || t.factor <= 0) return fit
  if ((max - t.base) * t.factor > 65535 + FIT_TOLERANCE) fit.over = { top: t.base + 65535 / t.factor }
  if ((min - t.base) * t.factor < -FIT_TOLERANCE) fit.under = { base: t.base }
  return fit
}
