/**
 * Pipeline stages 2–6 on one DL chunk with the Wasm port (wasm/pipeline_lib), in the fixed order of ADR 0015:
 * Blur / Sharpen → Noise → Erosion (hydraulic, then thermal) → water stages. Same inputs and order as the preview
 * (TerrainView), so a 1 × 1 plan matches the preview at the output resolution.
 * Call `await init()` of pipeline_lib before use.
 */
import { apply_blur_sharpen, apply_noise, apply_water_stage, DropletEroder, ThermalRelaxer } from '~~/wasm/pipeline_lib/pkg'
import type { ChunkEffects } from '~/types/dl'
import type { ErosionParams, NoiseParams } from '~/types/effects'
import type { RasterSize, SampleGrid } from '~/types/grid'
import type { WaterStageFields, WaterStageSettings } from '~/types/water'

interface ChunkWater {
  fields: WaterStageFields
  /** null: the water stages are off */
  settings: WaterStageSettings | null
  /** profileTable() */
  table: Float32Array
}

const blurSharpen = (h: Float32Array, mask: Uint8Array, size: RasterSize, spacing: number, e: ChunkEffects) =>
  apply_blur_sharpen(
    h,
    mask,
    size.width,
    size.height,
    spacing,
    e.blur.enabled,
    e.blur.amount,
    e.blur.radius,
    e.blur.threshold,
    e.blur.fade,
    e.blur.slopeLimit,
    e.sharpen.enabled,
    e.sharpen.amount,
    e.sharpen.radius,
    e.sharpen.threshold,
    e.sharpen.fade,
    e.sharpen.slopeLimit,
  )

const noise = (h: Float32Array, g: SampleGrid, p: NoiseParams, mask: Uint8Array, sdf: Float32Array) =>
  apply_noise(
    h,
    g.width,
    g.height,
    g.padding,
    g.origin?.nx ?? g.nx,
    g.origin?.ny ?? g.ny,
    g.spacing,
    g.origin?.i ?? 0,
    g.origin?.j ?? 0,
    p.amplitude,
    p.scale,
    p.octaves,
    p.seed,
    p.threshold,
    p.fade,
    p.slope,
    p.slopeFade,
    p.shoreFade,
    mask,
    sdf,
  )

/** Reports of the hydraulic step: the droplets run in this many parts (each droplet has its own number: same result) */
const HYDRAULIC_PARTS = 50

export const runChunkStages = (
  dem: Float32Array,
  g: SampleGrid,
  effects: ChunkEffects,
  erosion: ErosionParams | null,
  water: ChunkWater,
  /** `done`: share of the step (0–1), from the erosion steps */
  onStep?: (step: string, done?: number) => void,
): Float32Array => {
  const { mask, sdf } = water.fields
  onStep?.('effects')
  let h = blurSharpen(dem, mask, g, g.spacing, effects)
  if (effects.noise.enabled && effects.noise.amplitude > 0) h = noise(h, g, effects.noise, mask, sdf)
  if (erosion?.hydraulic) {
    onStep?.('hydraulic')
    const e = new DropletEroder(h, g.width, g.height, g.spacing, erosion.rain, erosion.maxTravel, erosion.brushRadius, erosion.strength, erosion.carry, erosion.seed, mask)
    try {
      // Hydraulic erosion runs per chunk (ADR 0009) on the droplets of the whole grid that start in the chunk, so the
      // chunks differ from the undivided grid only where droplets outside them changed the terrain (ADR 0021)
      if (g.origin) e.set_frame(g.origin.nx + 2 * g.padding, g.origin.ny + 2 * g.padding, g.origin.i, g.origin.j)
      const total = e.total
      for (let i = 0; i < HYDRAULIC_PARTS; i++) {
        e.run(Math.floor(total * i / HYDRAULIC_PARTS), Math.floor(total * (i + 1) / HYDRAULIC_PARTS))
        onStep?.('hydraulic', (i + 1) / HYDRAULIC_PARTS)
      }
      h = e.heights()
    } finally {
      e.free()
    }
  }
  if (erosion?.thermal) {
    onStep?.('thermal')
    const t = new ThermalRelaxer(h, dem, g.width, g.height, g.spacing, erosion.talusAngle, mask)
    try {
      const { iterations } = t
      for (let i = 1; i <= iterations; i++) {
        t.step()
        onStep?.('thermal', i / iterations)
      }
      h = t.heights()
    } finally {
      t.free()
    }
  }
  const s = water.settings
  if (s) {
    onStep?.('water')
    const f = water.fields
    h = apply_water_stage(
      h,
      g.width,
      f.mask,
      f.sdf,
      f.toOcean,
      f.toFresh,
      f.estuary,
      f.thinDist,
      f.thinHalf,
      f.lineDist,
      f.channelEstuary,
      f.correction,
      f.bathymetry,
      water.table,
      s.seaLevel,
      s.depthOcean,
      s.depthFresh,
      s.widthOcean,
      s.widthFresh,
      s.landWidthOcean,
      s.landWidthFresh,
      s.landOffset,
      s.useBathymetry,
      s.thinWater,
      s.waterLines,
      s.lineWidth,
      s.spacing,
    )
  }
  return h
}
