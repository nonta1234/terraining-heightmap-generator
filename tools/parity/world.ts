/**
 * Synthetic world for the parity tools: heights, an ocean left of a wavy coast, a lake, a river narrower than the
 * grid (thin water), a waterway line, two side by side, one that ends just before the coast, one over a dam between two ponds, levees along a piece of the river, a seabed and depth correction points. Everything is defined in whole-grid
 * sample coordinates (0 … nx − 1, 0 … ny − 1 is the core), so any part of the grid (the whole grid or a DL chunk) can be built
 * with the same values. Polygon edges are handed over like WaterRasterizer.finish() does.
 */
import { buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildPackedWaterLevel, buildWaterShape, sampleLevel } from '~/core/water/level'
import { buildThinWater, tightenThinShore } from '~/core/water/thin'
import { coarseCorrection, correctionFromCoarse, correctionNodes, defaultDepthPoints } from '~/core/water/depthCorrection'
import type { SampleGrid } from '~/types/grid'
import type { WaterFields, WaterLevelGrid, WaterLevelInput, WaterLevelOptions, WaterStageFields } from '~/types/water'

const RIVER_HALF_PX = 0.6

export interface WorldFields extends WaterFields {
  mask: Uint8Array
  thinDist: Float32Array
  thinHalf: Float32Array
  lines: Float32Array
}

const levelInput = (f: WorldFields, heights: Float32Array, options: WaterLevelOptions, seaLevel: number): WaterLevelInput =>
  ({ mask: f.mask, heights, fields: f, thin: f, lines: f.lines, options, seaLevel })

/** The surface of the fresh water on the preview's grid, as the shader takes it (fetchCoordinatorWorker) */
export const previewLevel = (g: SampleGrid, f: WorldFields, heights: Float32Array, options: WaterLevelOptions, seaLevel: number) =>
  buildPackedWaterLevel(levelInput(f, heights, options, seaLevel), g)

/** Fields of the water stage on a DL grid (dlChunkWorker): its own shape, the surface from the preview's */
export const stageFields = (g: SampleGrid, f: WorldFields, heights: Float32Array, options: WaterLevelOptions, seaLevel: number, level: WaterLevelGrid): Omit<WaterStageFields, 'correction' | 'bathymetry'> => {
  const shape = buildWaterShape(levelInput(f, heights, options, seaLevel), g)
  return { mask: f.mask, sdf: f.sdf, toOcean: f.toOcean, ...sampleLevel(level, g, shape, f.mask) }
}
export { cropLevel, levelGridOf } from '~/core/water/level'

export const makeWorld = ({ nx, ny, padding, sizeKm, heightKm }: Pick<SampleGrid, 'nx' | 'ny' | 'padding' | 'sizeKm' | 'heightKm'>) => {
  const coastX = (y: number) => 0.3 * nx + 0.05 * nx * Math.sin(y / 37)
  const riverX = (y: number) => 0.55 * nx + 0.04 * nx * Math.sin(y / 29)
  const lineY = (x: number) => 0.7 * ny + 0.03 * ny * Math.sin(x / 43)
  const lake = { x: 0.75 * nx, y: 0.3 * ny, r: 0.08 * Math.min(nx, ny) }
  // Two ponds with a dam between them, the lower one 50 m down
  const ponds = [{ x: 0.42 * nx, y: 0.45 * ny, r: 6, z: 300 }, { x: 0.42 * nx + 20, y: 0.45 * ny, r: 6, z: 250 }]
  const pondAt = (x: number, y: number, grow = 0) => ponds.find(p => (x - p.x) ** 2 + (y - p.y) ** 2 < (p.r + grow) ** 2)
  const demAt = (x: number, y: number) => {
    const pond = pondAt(x, y, 1)
    if (pond) return pond.z
    // A plain along a piece of the river, with a levee on both sides
    const off = Math.abs(x - riverX(y))
    if (off < 12 && Math.abs(y - 0.5 * ny) < 0.06 * ny) return 100 + 4 * Math.exp(-(((off - 2) / 0.8) ** 2))
    const inland = Math.max(0, (x - coastX(y)) / nx)
    return 30 + 1400 * inland * (0.6 + 0.4 * Math.sin(x / 41) * Math.cos(y / 57))
      + 60 * Math.sin((x + 2 * y) / 9) + 25 * Math.cos((3 * x - y) / 5)
      + 500 * Math.exp(-(((x - 0.85 * nx) / (0.04 * nx)) ** 2))
  }
  const maskAt = (x: number, y: number) => {
    if (x < coastX(y)) return 1
    if ((x - lake.x) ** 2 + (y - lake.y) ** 2 < lake.r ** 2) return 2
    if (Math.abs(x - riverX(y)) < RIVER_HALF_PX) return 2
    if (pondAt(x, y)) return 2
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
  // Outline by outline, as the tiles have them
  for (const l of [lake, ...ponds]) {
    for (let k = 0; k < 256; k++) {
      // Counterclockwise in y-down coordinates: the water on the left
      const a = -(k / 256) * 2 * Math.PI
      const b = -((k + 1) / 256) * 2 * Math.PI
      lakeEdges.push(l.x + l.r * Math.cos(a), l.y + l.r * Math.sin(a), l.x + l.r * Math.cos(b), l.y + l.r * Math.sin(b))
    }
  }
  for (let y = start; y < endY; y += 2) {
    river.push(riverX(y) + RIVER_HALF_PX, y, riverX(y + 2) + RIVER_HALF_PX, y + 2) // right bank, going down
    river.push(riverX(y + 2) - RIVER_HALF_PX, y + 2, riverX(y) - RIVER_HALF_PX, y) // left bank, going up
  }
  for (let x = start; x < endX; x += 2) lines.push(x, lineY(x), x + 2, lineY(x + 2))
  lines.push(ponds[0]!.x, ponds[0]!.y, ponds[1]!.x, ponds[1]!.y)
  // Two lines side by side, as the two sides of a canal are mapped, across the grid
  const canalY = (x: number) => 0.86 * ny + 0.12 * x
  for (const side of [0, 2.3]) for (let x = start; x < endX; x += 8) lines.push(x, canalY(x) + side, x + 8, canalY(x + 8) + side)
  const outletY = 0.2 * ny
  const outletX = coastX(outletY) + 1.5
  lines.push(outletX + 40, outletY, outletX, outletY)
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
    const waterways = local(lines)
    const fields: WorldFields = {
      mask,
      ...distance,
      thinDist: thin.thinDist,
      thinHalf: thin.thinHalf,
      lines: waterways,
    }
    return { dem, bathymetry, correction: correctionFromCoarse(coarse, g, correctionNodes({ sizeKm, heightKm }, g)), fields }
  }
  return { inputs }
}
