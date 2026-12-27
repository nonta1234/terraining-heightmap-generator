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

import { meshSample } from '~/core/preview/meshLimits'
import type { LabelCandidates, LabelGrid, MeshSegments } from '~/types/preview'

/** Interval of the labeled contours (m): the index contours of the shader */
export const LABEL_INTERVAL_M = 100
/** Finest tier: 2^MAX_TIER lattice cells along the longer side */
const MAX_TIER = 7
/** Finest lattice spacing (samples): finer tiers add nothing a label could use */
const MIN_SPACING = 4
/** Upper bound of the candidates, coarse tiers kept first */
const MAX_CANDIDATES = 40000

/**
 * Candidates of the labels, ordered from the coarsest tier to the finest (the order is the priority when labels
 * overlap). Only the inner area; no label on 0 m (it follows the coastline closely)
 */
export const labelCandidates = (grid: LabelGrid, data: Float32Array): LabelCandidates => {
  const { width, padding: p, nx, ny } = grid
  const sx = new Float32Array(MAX_CANDIDATES)
  const sy = new Float32Array(MAX_CANDIDATES)
  const level = new Float32Array(MAX_CANDIDATES)
  let count = 0
  const used = { x: new Set<number>(), y: new Set<number>() }

  /** Crossings along one lattice line: column x (vertical) or row y (horizontal) */
  const scan = (fixed: number, vertical: boolean) => {
    const at = (k: number) => (vertical ? data[k * width + fixed]! : data[fixed * width + k]!)
    const n = vertical ? ny : nx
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

  // The shorter side takes the tiers with about the same spacing, so it starts some tiers later
  const long = Math.max(nx, ny) - 1
  const later = (n: number) => Math.round(Math.log2(long / Math.max(n - 1, 1)))
  const axes = { x: { n: nx, later: later(nx) }, y: { n: ny, later: later(ny) } }
  for (let tier = 1; tier <= MAX_TIER && count < MAX_CANDIDATES; tier++) {
    if (tier > 1 && long / 2 ** tier < MIN_SPACING) break
    // The line j of an axis this tier adds: the odd multiples of its spacing (the even ones are the coarser tiers')
    const add = (j: number, axis: 'x' | 'y') => {
      const a = axes[axis]
      const cells = 2 ** (tier - a.later)
      if (j >= cells) return
      const line = p + Math.round(j * (a.n - 1) / cells)
      if (used[axis].has(line)) return
      used[axis].add(line)
      scan(line, axis === 'x')
    }
    for (let j = 1; j < 2 ** tier; j += 2) {
      add(j, 'x')
      add(j, 'y')
    }
  }
  return { sx, sy, level, count }
}

/**
 * Heights (m) at the vertices of the 3D mesh, (segments.x + 1) × (segments.y + 1), as the vertex shader samples them (on the
 * samples: meshSample): the surface the labels can be hidden behind
 */
export const meshHeights = (grid: LabelGrid, data: Float32Array, segments: MeshSegments): Float32Array => {
  const { width, height, padding: p, nx, ny } = grid
  const out = new Float32Array((segments.x + 1) * (segments.y + 1))
  const bilinear = (x: number, y: number) => {
    const x0 = Math.min(Math.floor(x), width - 1)
    const y0 = Math.min(Math.floor(y), height - 1)
    const x1 = Math.min(x0 + 1, width - 1)
    const y1 = Math.min(y0 + 1, height - 1)
    const tx = x - x0
    const ty = y - y0
    const top = data[y0 * width + x0]! * (1 - tx) + data[y0 * width + x1]! * tx
    const bottom = data[y1 * width + x0]! * (1 - tx) + data[y1 * width + x1]! * tx
    return top * (1 - ty) + bottom * ty
  }
  for (let j = 0; j <= segments.y; j++) {
    const y = p + meshSample(j, segments.y, ny)
    for (let i = 0; i <= segments.x; i++) out[j * (segments.x + 1) + i] = bilinear(p + meshSample(i, segments.x, nx), y)
  }
  return out
}
