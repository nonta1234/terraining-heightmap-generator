/**
 * Elevation label candidates of the preview contours (user decision 2026-12-12: a label on every 100 m contour, 2D and
 * 3D, always horizontal, no label on 0 m, labels on the seabed too). Pure functions on the final heights read back
 * from the GPU.
 *
 * Instead of tracing whole contour lines, candidates are the points where the contours cross a lattice of grid
 * columns and rows: the center lines first, then the lines halfway between them, and so on (tiers). A contour gets a
 * candidate about every lattice spacing along it, the coarse tiers give the zoomed-out view a few well spread labels
 * and the finer tiers fill in when zoomed in. The work is the lattice lines only (about 2 · 2^MAX_TIER · n samples),
 * a few milliseconds even at 4096, so it runs on the main thread right after the read-back.
 */

/** Interval of the labeled contours (m): the index contours of the shader */
export const LABEL_INTERVAL_M = 100
/** Finest tier: 2^MAX_TIER lattice cells per side */
const MAX_TIER = 7
/** Finest lattice spacing (samples): finer tiers add nothing a label could use */
const MIN_SPACING = 4
/** Upper bound of the candidates, coarse tiers kept first */
const MAX_CANDIDATES = 40000

export interface LabelGrid {
  /** Full side (n + 2 · padding) */
  side: number
  padding: number
  /** Inner side */
  n: number
}

export interface LabelCandidates {
  /** Sample coordinates (continuous, padded grid) */
  sx: Float32Array
  sy: Float32Array
  /** Contour height (m) */
  level: Float32Array
  count: number
}

/**
 * Candidates of the labels, ordered from the coarsest tier to the finest (the order is the priority when labels
 * overlap). Only the inner area; no label on 0 m (it follows the coastline closely)
 */
export const labelCandidates = (grid: LabelGrid, data: Float32Array): LabelCandidates => {
  const { side, padding: p, n } = grid
  const sx = new Float32Array(MAX_CANDIDATES)
  const sy = new Float32Array(MAX_CANDIDATES)
  const level = new Float32Array(MAX_CANDIDATES)
  let count = 0
  const used = new Set<number>()

  /** Crossings along one lattice line: column x (vertical) or row y (horizontal) */
  const scan = (fixed: number, vertical: boolean) => {
    const at = (k: number) => (vertical ? data[k * side + fixed]! : data[fixed * side + k]!)
    let a = at(p)
    for (let k = p; k < p + n - 1 && count < MAX_CANDIDATES; k++) {
      const b = at(k + 1)
      const lo = Math.min(a, b)
      const hi = Math.max(a, b)
      // Levels L with lo < L <= hi
      for (let l = Math.floor(lo / LABEL_INTERVAL_M) + 1; l * LABEL_INTERVAL_M <= hi && count < MAX_CANDIDATES; l++) {
        if (l === 0) continue
        const v = l * LABEL_INTERVAL_M
        const t = (v - a) / (b - a)
        if (vertical) {
          sx[count] = fixed
          sy[count] = k + t
        } else {
          sx[count] = k + t
          sy[count] = fixed
        }
        level[count] = v
        count++
      }
      a = b
    }
  }

  for (let tier = 1; tier <= MAX_TIER && count < MAX_CANDIDATES; tier++) {
    const cells = 2 ** tier
    const spacing = (n - 1) / cells
    if (tier > 1 && spacing < MIN_SPACING) break
    // The lines this tier adds: the odd multiples of its spacing (the even ones are the coarser tiers')
    for (let j = 1; j < cells; j += 2) {
      const line = p + Math.round(j * spacing)
      if (used.has(line)) continue
      used.add(line)
      scan(line, true)
      scan(line, false)
    }
  }
  return { sx, sy, level, count }
}

/**
 * Heights (m) at the vertices of the 3D mesh, (segments + 1)², as the vertex shader samples them (bilinear at
 * uvToSample): the surface the labels can be hidden behind
 */
export const meshHeights = (grid: LabelGrid, data: Float32Array, segments: number): Float32Array => {
  const { side, padding: p, n } = grid
  const out = new Float32Array((segments + 1) ** 2)
  const bilinear = (x: number, y: number) => {
    const x0 = Math.min(Math.floor(x), side - 1)
    const y0 = Math.min(Math.floor(y), side - 1)
    const x1 = Math.min(x0 + 1, side - 1)
    const y1 = Math.min(y0 + 1, side - 1)
    const tx = x - x0
    const ty = y - y0
    const top = data[y0 * side + x0]! * (1 - tx) + data[y0 * side + x1]! * tx
    const bottom = data[y1 * side + x0]! * (1 - tx) + data[y1 * side + x1]! * tx
    return top * (1 - ty) + bottom * ty
  }
  for (let j = 0; j <= segments; j++) {
    const y = p + j / segments * (n - 1)
    for (let i = 0; i <= segments; i++) out[j * (segments + 1) + i] = bilinear(p + i / segments * (n - 1), y)
  }
  return out
}
