/**
 * Preview vs DL parity (runs in a browser page, see run-preview.mjs): the synthetic world through the preview
 * (TerrainView: GLSL passes, erosion in Wasm from the GPU readback, as erosionRunner) and through the DL stages
 * (runChunkStages, an undivided grid), compared over the core. The result is POSTed to /result.
 */
import init, { DropletEroder, ThermalRelaxer } from '~~/wasm/pipeline_lib/pkg'
import { TerrainView } from '~/core/preview/TerrainView'
import { runChunkStages } from '~/core/dl/stages'
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { caseHeights, caseParams, chosenCases, diff, levelOptions, stageSettings, verdict, type Diff } from './cases'
import { levelGridOf, makeWorld, previewLevel, stageFields } from './world'
import type { RasterSize } from '~/types/grid'

const run = async () => {
  await init({ module_or_path: '/pipeline_lib_bg.wasm' })
  const q = new URLSearchParams(location.search)
  const n = Number(q.get('n') ?? 512)
  const h = Number(q.get('h') ?? n)
  const tolerance = Number(q.get('tolerance') ?? 0.05)
  const g = createSampleGrid({
    lng: 139.7,
    lat: 35.6,
    sizeKm: Number(q.get('km') ?? 10),
    angle: Number(q.get('angle') ?? 0),
    outputResolution: n,
    outputResolutionH: h,
    previewResolution: Math.max(n, h),
    sampling: (q.get('sampling') ?? 'vertex') as 'vertex' | 'cell-center',
    // Enough for every case (the largest DL padding of CASES is about 1,700 m)
    paddingMeters: Number(q.get('pad') ?? 1800),
  })
  const inp = makeWorld(g).inputs(g, -g.padding, -g.padding)
  const view = new TerrainView(document.getElementById('stage')!)
  view.setMode('2d')
  const noMesh = { positions: new Float32Array(0), types: new Uint8Array(0), indices: new Uint32Array(0) }
  const results: { name: string, verdict: string, diff: Diff }[] = []
  for (const c of chosenCases(q.get('only'), q.get('part'))) {
    const { effects, water, erosion, table } = caseParams(c)
    const correction = c.correction ? inp.correction : null
    const heights = caseHeights(c, inp.dem, inp.bathymetry, inp.fields.mask)
    const bathymetry = c.bathymetry ? heights.bathymetry : null

    // Preview
    view.setDem(g, heights.dem.slice())
    const level = previewLevel(g, inp.fields, heights.dem, levelOptions(c), c.seaLevel ?? 0)
    view.setWater(g, { ...inp.fields, mesh: noMesh, level })
    view.setEffects(structuredClone(effects))
    view.setWaterStage(structuredClone(water))
    view.setThinWater(!!c.thinWater)
    view.setWaterLines(!!c.waterLines, levelOptions(c).lineWidth)
    view.setBathymetry(g, bathymetry)
    view.setUseBathymetry(!!c.bathymetry)
    view.setDepthCorrection(g, correction)
    view.setErosionDelta(null, null)
    if (erosion) {
      // As erosionRunner: stages 2–3 read back from the GPU, eroded in Wasm, the change handed back as a delta
      const read = view.readErosionInput()!
      let h = read.input
      if (erosion.hydraulic) {
        const e = new DropletEroder(h, g.width, g.height, g.spacing, erosion.rain, erosion.maxTravel, erosion.brushRadius, erosion.strength, erosion.carry, erosion.seed, inp.fields.mask)
        e.run(0, e.total)
        h = e.heights()
        e.free()
      }
      if (erosion.thermal) {
        const t = new ThermalRelaxer(h, read.reference, g.width, g.height, g.spacing, erosion.talusAngle, inp.fields.mask)
        for (let k = t.iterations; k > 0; k--) t.step()
        h = t.heights()
        t.free()
      }
      const delta = new Float32Array(h.length)
      for (let k = 0; k < h.length; k++) delta[k] = h[k]! - read.input[k]!
      view.setErosionDelta(g, delta)
    }
    // readFinalHeights runs the effects first (they are applied lazily, on the next frame)
    view.readFinalHeights()
    const preview = (view as unknown as { readStagedHeights(size: RasterSize): Float32Array }).readStagedHeights(g)

    // DL (undivided)
    const dl = runChunkStages(heights.dem.slice(), g, effects, erosion, {
      fields: { ...stageFields(g, inp.fields, heights.dem, levelOptions(c), c.seaLevel ?? 0, levelGridOf(level, g)), correction, bathymetry },
      settings: stageSettings(c, water, g.spacing),
      table,
    })
    const r = diff(preview, dl, g, g.width, g.padding * g.width + g.padding)
    results.push({ name: c.name, verdict: verdict(c, r, tolerance), diff: r })
  }
  // Sensitivity of the droplets: the same erosion on the DEM and on the DEM ± 0.0001 m
  const erode = (h: Float32Array) => {
    const e = new DropletEroder(h, g.width, g.height, g.spacing, 100, 200, 20, 100, 100, 0, inp.fields.mask)
    e.run(0, e.total)
    const o = e.heights()
    e.free()
    return o
  }
  const jitter = inp.dem.map((v, i) => ((Math.imul(i, 2654435761) >>> 0) % 1000 < 500 ? v + 1e-4 : v - 1e-4))
  const sensitivity = diff(erode(jitter), erode(inp.dem), g, g.width, g.padding * g.width + g.padding)
  const gl = (view as unknown as { renderer: { getContext(): WebGL2RenderingContext } }).renderer.getContext()
  const renderer = String(gl.getParameter(gl.RENDERER))
  view.dispose()
  return { grid: { nx: g.nx, ny: g.ny, padding: g.padding, spacing: g.spacing, km: g.sizeKm, angle: g.angle, sampling: g.sampling }, tolerance, renderer, results, sensitivity }
}

run().then(
  r => fetch('/result', { method: 'POST', body: JSON.stringify(r) }),
  (e: unknown) => fetch('/result', { method: 'POST', body: JSON.stringify({ error: String(e), stack: (e as Error).stack }) }),
)
