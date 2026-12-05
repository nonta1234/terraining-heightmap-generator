/**
 * Erosion worker (ADR 0021, ADR 0015 §3): runs the droplet erosion off the main thread.
 * Work is split into batches; between batches the worker yields so that cancel() and progress messages get through.
 */
import * as Comlink from 'comlink'
import { DropletEroder, type ErosionGrid, type ErosionParams } from '~/core/effects/erosion'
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

  /**
   * Erode `input` (heights of the stage input, side²) and return the change of height (m) per sample.
   * onProgress(done, total) is called between batches. A later erode() or cancel() cancels this one.
   */
  public async erode(
    input: Float32Array,
    grid: ErosionGrid,
    params: ErosionParams,
    mask: Uint8Array | null,
    onProgress?: (done: number, total: number) => void,
  ): Promise<{ delta: Float32Array, ms: number }> {
    const generation = ++this.generation
    const t0 = performance.now()
    const eroder = new DropletEroder(input, grid, params, mask)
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
      onProgress?.(done, total)
      await yieldToEvents()
      if (generation !== this.generation) throw new CancelledError()
    }
    const delta = eroder.delta(input)
    return Comlink.transfer({ delta, ms: performance.now() - t0 }, [delta.buffer])
  }

  public cancel() {
    this.generation++
  }
}

Comlink.expose(new ErosionWorker())
export type ErosionWorkerType = InstanceType<typeof ErosionWorker>
