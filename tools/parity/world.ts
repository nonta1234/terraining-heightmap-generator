/**
 * Synthetic world for the parity tools: heights, an ocean left of a wavy coast, a lake, a river narrower than the
 * grid (thin water), a waterway line, a seabed and depth correction points. Everything is defined in whole-grid
 * sample coordinates (0 … nx − 1, 0 … ny − 1 is the core), so any part of the grid (the whole grid or a DL chunk) can be built
 * with the same values. Polygon edges are handed over like WaterRasterizer.finish() does.
 */
import { buildChannelEstuaryWasm, buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildLineDistance, buildThinWater, tightenThinShore } from '~/core/water/thin'
import { coarseCorrection, correctionFromCoarse, defaultDepthPoints } from '~/core/water/depthCorrection'
import type { SampleGrid } from '~/types/grid'
import type { WaterStageFields } from '~/core/water/stage'

const RIVER_HALF_PX = 0.6

export const makeWorld = ({ nx, ny, padding, sizeKm, heightKm }: Pick<SampleGrid, 'nx' | 'ny' | 'padding' | 'sizeKm' | 'heightKm'>) => {
  const coastX = (y: number) => 0.3 * nx + 0.05 * nx * Math.sin(y / 37)
  const riverX = (y: number) => 0.55 * nx + 0.04 * nx * Math.sin(y / 29)
  const lineY = (x: number) => 0.7 * ny + 0.03 * ny * Math.sin(x / 43)
  const lake = { x: 0.75 * nx, y: 0.3 * ny, r: 0.08 * Math.min(nx, ny) }
  const demAt = (x: number, y: number) => {
    const inland = Math.max(0, (x - coastX(y)) / nx)
    return 30 + 1400 * inland * (0.6 + 0.4 * Math.sin(x / 41) * Math.cos(y / 57))
      + 60 * Math.sin((x + 2 * y) / 9) + 25 * Math.cos((3 * x - y) / 5)
      + 500 * Math.exp(-(((x - 0.85 * nx) / (0.04 * nx)) ** 2))
  }
  const maskAt = (x: number, y: number) => {
    if (x < coastX(y)) return 1
    if ((x - lake.x) ** 2 + (y - lake.y) ** 2 < lake.r ** 2) return 2
    if (Math.abs(x - riverX(y)) < RIVER_HALF_PX) return 2
    return 0
  }
  const seabedAt = (x: number, y: number) => -Math.min(400, 3 * (coastX(y) - x) + 10)

  // Edges in whole-grid coordinates, a little beyond the padded grid
  const start = -padding - 4
  const endX = nx + padding + 4
  const endY = ny + padding + 4
  const coast: number[] = []
  const lakeEdges: number[] = []
  const river: number[] = []
  const lines: number[] = []
  for (let y = start; y < endY; y += 2) coast.push(coastX(y), y, coastX(y + 2), y + 2)
  for (let k = 0; k < 256; k++) {
    // Counterclockwise in y-down coordinates: the water on the left
    const a = -(k / 256) * 2 * Math.PI
    const b = -((k + 1) / 256) * 2 * Math.PI
    lakeEdges.push(lake.x + lake.r * Math.cos(a), lake.y + lake.r * Math.sin(a), lake.x + lake.r * Math.cos(b), lake.y + lake.r * Math.sin(b))
  }
  for (let y = start; y < endY; y += 2) {
    river.push(riverX(y) + RIVER_HALF_PX, y, riverX(y + 2) + RIVER_HALF_PX, y + 2) // right bank, going down
    river.push(riverX(y + 2) - RIVER_HALF_PX, y + 2, riverX(y) - RIVER_HALF_PX, y) // left bank, going up
  }
  for (let x = start; x < endX; x += 2) lines.push(x, lineY(x), x + 2, lineY(x + 2))
  const segments = [...coast, ...lakeEdges, ...river]
  const freshShore = [...lakeEdges, ...river]

  const points = defaultDepthPoints()
  points.push({ x: 0.15, y: 0.4, depth: 60 }, { x: 0.75, y: 0.3, depth: 30 }, { x: 0.1, y: 0.8, depth: 100 })
  const coarse = coarseCorrection(points, { sizeKm, heightKm })

  /**
   * Inputs of a grid whose sample (0, 0) is whole-grid sample (ox, oy): (−padding, −padding) for the whole grid,
   * (start − padding, …) for a DL chunk. Edges are kept when they come within 4 px of the grid (as the tiles that
   * cover it would give)
   */
  const inputs = (g: SampleGrid, ox: number, oy: number) => {
    const { width, height } = g
    const local = (e: number[]) => {
      const out: number[] = []
      for (let k = 0; k < e.length; k += 4) {
        const ax = e[k]! - ox
        const ay = e[k + 1]! - oy
        const bx = e[k + 2]! - ox
        const by = e[k + 3]! - oy
        if (Math.max(ax, bx) < -4 || Math.min(ax, bx) > width + 4 || Math.max(ay, by) < -4 || Math.min(ay, by) > height + 4) continue
        out.push(ax, ay, bx, by)
      }
      return new Float32Array(out)
    }
    const dem = new Float32Array(width * height)
    const mask = new Uint8Array(width * height)
    const bathymetry = new Float32Array(width * height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        dem[y * width + x] = demAt(x + ox, y + oy)
        mask[y * width + x] = maskAt(x + ox, y + oy)
        bathymetry[y * width + x] = seabedAt(x + ox, y + oy)
      }
    }
    const distance = buildWaterFieldsWasm(mask, g, g.spacing, local(segments))
    const thin = buildThinWater(local(freshShore), g, g.spacing)
    tightenThinShore(distance.sdf, mask, thin.banks, g, g.spacing)
    const lineDist = buildLineDistance(local(lines), g, g.spacing)
    const fields: Omit<WaterStageFields, 'correction' | 'bathymetry'> = {
      mask,
      ...distance,
      thinDist: thin.thinDist,
      thinHalf: thin.thinHalf,
      lineDist,
      channelEstuary: buildChannelEstuaryWasm(mask, g, g.spacing, { ...thin, lineDist }),
    }
    return { dem, bathymetry, correction: correctionFromCoarse(coarse, g), fields }
  }
  return { inputs }
}
