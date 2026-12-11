/**
 * Pipeline stages 2–6 on one DL chunk with the Wasm port (wasm/pipeline_lib), in the fixed order of ADR 0015:
 * Blur / Sharpen → Noise → Erosion (hydraulic, then thermal) → water stages. Same inputs and order as the preview
 * (TerrainView), so a 1 × 1 plan matches the preview at the output resolution.
 * Call `await init()` of pipeline_lib before use.
 */
import { apply_blur_sharpen, apply_noise, apply_water_stage, DropletEroder, ThermalRelaxer } from '~~/wasm/pipeline_lib/pkg'
import type { BlurSharpenParams } from '~/core/effects/blurSharpen'
import type { NoiseParams } from '~/core/effects/noise'
import type { ErosionParams } from '~/core/effects/erosion'
import type { SampleGrid } from '~/core/grid/sampleGrid'
import type { WaterStageFields, WaterStageSettings } from '~/core/water/stage'

export interface ChunkEffects {
  blur: BlurSharpenParams
  sharpen: BlurSharpenParams
  noise: NoiseParams
}

interface ChunkWater {
  fields: WaterStageFields
  /** null: the water stages are off */
  settings: WaterStageSettings | null
  /** profileTable() */
  table: Float32Array
}

const blurSharpen = (h: Float32Array, side: number, spacing: number, e: ChunkEffects) =>
  apply_blur_sharpen(
    h,
    side,
    spacing,
    e.blur.enabled,
    e.blur.amount,
    e.blur.radius,
    e.blur.threshold,
    e.blur.fade,
    e.sharpen.enabled,
    e.sharpen.amount,
    e.sharpen.radius,
    e.sharpen.threshold,
    e.sharpen.fade,
  )

const noise = (h: Float32Array, g: SampleGrid, p: NoiseParams, mask: Uint8Array, sdf: Float32Array) =>
  apply_noise(
    h,
    g.side,
    g.padding,
    g.origin?.n ?? g.n,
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

export const runChunkStages = (
  dem: Float32Array,
  g: SampleGrid,
  effects: ChunkEffects,
  erosion: ErosionParams | null,
  water: ChunkWater,
  onStep?: (step: string) => void,
): Float32Array => {
  const { mask, sdf } = water.fields
  onStep?.('effects')
  let h = blurSharpen(dem, g.side, g.spacing, effects)
  if (effects.noise.enabled && effects.noise.amplitude > 0) h = noise(h, g, effects.noise, mask, sdf)
  if (erosion?.hydraulic) {
    onStep?.('hydraulic')
    const e = new DropletEroder(h, g.side, g.spacing, erosion.rain, erosion.maxTravel, erosion.brushRadius, erosion.strength, erosion.carry, erosion.seed, mask)
    try {
      // Hydraulic erosion runs per chunk (ADR 0009) on the droplets of the whole grid that start in the chunk, so the
      // chunks differ from the undivided grid only where droplets outside them changed the terrain (ADR 0021)
      if (g.origin) e.set_frame(g.origin.n + 2 * g.padding, g.origin.i, g.origin.j)
      e.run(0, e.total)
      h = e.heights()
    } finally {
      e.free()
    }
  }
  if (erosion?.thermal) {
    onStep?.('thermal')
    const t = new ThermalRelaxer(h, dem, g.side, g.spacing, erosion.talusAngle, mask)
    try {
      for (let i = t.iterations; i > 0; i--) t.step()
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
      f.mask,
      f.sdf,
      f.toOcean,
      f.toFresh,
      f.estuary,
      f.thinDist,
      f.thinHalf,
      f.lineDist,
      f.correction,
      f.bathymetry,
      water.table,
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
