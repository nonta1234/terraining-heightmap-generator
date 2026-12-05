/**
 * Erosion worker (ADR 0021, ADR 0015 §3): runs the hydraulic (droplets) and thermal erosion off the main thread,
 * with the Wasm port (wasm/pipeline_lib, bit-identical to the TS reference in app/core/effects/erosion.ts).
 * Work is split into batches; between batches the worker yields so that cancel() and progress messages get through.
 */
import * as Comlink from 'comlink'
import init, { DropletEroder, ThermalRelaxer } from '~~/wasm/pipeline_lib/pkg'
import type { ErosionGrid, ErosionParams } from '~/core/effects/erosion'
import { CancelledError } from '~/core/fetch/scheduler'

/** Time slice between yields (ms) */
const SLICE_MS = 50

const yieldToEvents = () => new Promise<void>((resolve) => {
  const channel = new MessageChannel()
  channel.port1.onmessage = () => resolve()
  channel.port2.postMessage(null)
})

class ErosionWorker {
  private generation = 0
  private ready?: Promise<unknown>

  /**
   * Erode `input` (heights of the stage input, side²) and return the change of height (m) per sample.
   * `reference` is the DEM before stages 2–3 (Blur / Sharpen / Noise): thermal erosion keeps its steepness.
   * onProgress(phase, done, total) is called between batches. A later erode() or cancel() cancels this one.
   */
  public async erode(
    input: Float32Array,
    reference: Float32Array,
    grid: ErosionGrid,
    params: ErosionParams,
    mask: Uint8Array | null,
    onProgress?: (phase: 'hydraulic' | 'thermal', done: number, total: number) => void,
  ): Promise<{ delta: Float32Array, ms: number }> {
    const generation = ++this.generation
    const t0 = performance.now()
    this.ready ??= init()
    await this.ready
    const check = async () => {
      await yieldToEvents()
      if (generation !== this.generation) throw new CancelledError()
    }
    const waterMask = mask ?? undefined
    let heights = input
    if (params.hydraulic) {
      const eroder = new DropletEroder(input, grid.side, grid.spacing, params.rain, params.maxTravel, params.brushRadius, params.strength, params.carry, params.seed, waterMask)
      try {
        const total = eroder.total
        let done = 0
        let batch = 2000
        while (done < total) {
          const ts = performance.now()
          const to = Math.min(done + batch, total)
          eroder.run(done, to)
          done = to
          // Aim at SLICE_MS per batch
          const spent = performance.now() - ts
          batch = Math.max(500, Math.round(batch * Math.min(Math.max(SLICE_MS / Math.max(spent, 1), 0.5), 2)))
          onProgress?.('hydraulic', done, total)
          await check()
        }
        heights = eroder.heights()
      } finally {
        eroder.free()
      }
    }
    if (params.thermal) {
      const relaxer = new ThermalRelaxer(heights, reference, grid.side, grid.spacing, params.talusAngle, waterMask)
      try {
        const iterations = relaxer.iterations
        for (let i = 0; i < iterations; i++) {
          relaxer.step()
          onProgress?.('thermal', i + 1, iterations)
          await check()
        }
        heights = relaxer.heights()
      } finally {
        relaxer.free()
      }
    }
    const delta = new Float32Array(input.length)
    for (let i = 0; i < delta.length; i++) delta[i] = heights[i]! - input[i]!
    return Comlink.transfer({ delta, ms: performance.now() - t0 }, [delta.buffer])
  }

  public cancel() {
    this.generation++
  }
}

Comlink.expose(new ErosionWorker())
export type ErosionWorkerType = InstanceType<typeof ErosionWorker>
