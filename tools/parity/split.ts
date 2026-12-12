/**
 * DL split parity (Node): the synthetic world through an undivided plan (1 × 1) and a split plan (cols × cols),
 * the way dlChunkWorker (stages, stored part) and renderOutput pass 2 (seam crossfade weights) do it. Fetching and
 * resampling are left out: each chunk gets the world's values on its own grid.
 * Usage: see README.md
 */
import { readFileSync } from 'node:fs'
import init from '~~/wasm/pipeline_lib/pkg'
import { runChunkStages } from '~/core/dl/stages'
import { axisWeight, blendSamples, planChunks, storedRange } from '~/core/dl/plan'
import { dlPaddingMeters } from '~/core/dl/padding'
import { chunkGrid, createSampleGrid, type SampleGrid } from '~/core/grid/sampleGrid'
import { CASES, caseParams, diff, line, reportOnly, stageSettings, verdict, type Case } from './cases'
import { makeWorld } from './world'

const args = Object.fromEntries(process.argv.slice(2).map(a => a.split('=') as [string, string]))
const N = Number(args.n ?? 1024)
const KM = Number(args.km ?? 14.336)
const ANGLE = Number(args.angle ?? 17)
const COLS = Number(args.cols ?? 2)
const SAMPLING = (args.sampling ?? 'vertex') as 'vertex' | 'cell-center'
const TOLERANCE_M = Number(args.tolerance ?? 0.05)
const ONLY = args.only

/** The whole output of a cols × cols plan (n × n, outer ring 0) */
const render = (whole: SampleGrid, cols: number, c: Case) => {
  const { effects, water, erosion, table } = caseParams(c)
  const n = whole.n
  const P = whole.padding
  const plan = planChunks(n, Math.ceil(n / cols))
  if (plan.cols !== cols) throw new Error(`the plan has ${plan.cols} columns, not ${cols}`)
  const eroding = !!erosion && (erosion.hydraulic || erosion.thermal)
  const blend = eroding ? blendSamples(plan, whole.spacing, P) : 0
  const world = makeWorld(n, P)
  const out = new Float64Array(n * n)
  for (const ch of plan.chunks) {
    const g = chunkGrid(whole, ch.x.start, ch.y.start, plan.core)
    const s = g.side
    const inp = world.inputs(g, ch.x.start - P, ch.y.start - P)
    const h = runChunkStages(inp.dem, g, effects, erosion, {
      fields: { ...inp.fields, correction: c.correction ? inp.correction : null, bathymetry: c.bathymetry ? inp.bathymetry : null },
      settings: stageSettings(c, water, g.spacing),
      table,
    })
    const rx = storedRange(ch.x, blend, n, 0)
    const ry = storedRange(ch.y, blend, n, 0)
    for (let y = ry.ext0; y < ry.ext1; y++) {
      const wy = axisWeight(ch.y, blend, n, y)
      if (wy === 0) continue
      for (let x = rx.ext0; x < rx.ext1; x++) {
        const wt = wy * axisWeight(ch.x, blend, n, x)
        if (wt !== 0) out[y * n + x]! += wt * h[(y - ch.y.start + P) * s + (x - ch.x.start + P)]!
      }
    }
  }
  const seams = plan.chunks.filter(ch => ch.row === 0 && ch.col > 0).map(ch => ch.x.own0)
  return { out: Float32Array.from(out), blend, seams }
}

/** Mean step |h(x) − h(x − 1)| across the seam columns and rows, and over columns / rows away from them */
const seamSteps = (o: Float32Array, seams: number[], blend: number) => {
  const step = (x: number, vertical: boolean) => {
    let t = 0
    for (let k = 0; k < N; k++) t += vertical ? Math.abs(o[k * N + x]! - o[k * N + x - 1]!) : Math.abs(o[x * N + k]! - o[(x - 1) * N + k]!)
    return t / N
  }
  let at = 0
  let away = 0
  let m = 0
  for (const s of seams) {
    at += (step(s, true) + step(s, false)) / 2
    for (let d = blend + 10; d < blend + 40; d++) {
      for (const x of [s - d, s + d]) {
        if (x < 1 || x >= N) continue
        away += (step(x, true) + step(x, false)) / 2
        m++
      }
    }
  }
  return { at: at / seams.length, away: away / m }
}

const main = async () => {
  await init({ module_or_path: readFileSync(new URL('../../../wasm/pipeline_lib/pkg/pipeline_lib_bg.wasm', import.meta.url)) })
  console.log(`DL split parity: 1 × 1 vs ${COLS} × ${COLS}, n ${N}, ${KM} km, ${SAMPLING}, ${ANGLE}°, tolerance ${TOLERANCE_M} m`)
  let failed = 0
  for (const c of CASES.filter(x => !ONLY || x.name.includes(ONLY))) {
    const { effects, water, erosion } = caseParams(c)
    const lengthM = KM * 1000
    const spacing = SAMPLING === 'vertex' ? lengthM / (N - 1) : lengthM / N
    const paddingMeters = dlPaddingMeters({ effects, erosion, water: { ocean: water.ocean, fresh: water.fresh } }, spacing)
    const whole = createSampleGrid({ lng: 139.7, lat: 35.6, sizeKm: KM, angle: ANGLE, outputResolution: N, previewResolution: N, sampling: SAMPLING, paddingMeters })
    const t0 = performance.now()
    const one = render(whole, 1, c)
    const split = render(whole, COLS, c)
    const r = diff(one.out, split.out, N)
    const v = verdict(c, r, TOLERANCE_M)
    if (v === 'FAIL') failed++
    let extra = `  (padding ${whole.padding} px, blend ${split.blend} px, ${((performance.now() - t0) / 1000).toFixed(1)} s)`
    if (reportOnly(c)) {
      // The seam should be no steeper than the terrain around it; a step only at the seam would be a seam
      const s = seamSteps(split.out, split.seams, split.blend)
      const u = seamSteps(one.out, split.seams, split.blend)
      extra += `\n${''.padEnd(41)}step at the seam / away: split ${s.at.toFixed(3)} / ${s.away.toFixed(3)}, 1 × 1 ${u.at.toFixed(3)} / ${u.away.toFixed(3)}`
    }
    console.log(line(c.name, r, v, extra))
  }
  console.log(failed ? `${failed} case(s) over the tolerance` : 'all checked cases within the tolerance')
  process.exitCode = failed ? 1 : 0
}

void main()
