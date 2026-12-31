/**
 * The parts of a Preview that do not need each other, each in a worker of its own (2026-12-31): the distance fields of the
 * water while the terrain is assembled, the look of the rivers beside their level, and the land cover, which held up the
 * water before. A worker ends with its part, since its Wasm memory never shrinks. The surface of the water itself is
 * worked out in one piece: it goes from the sea up the rivers
 */
import * as Comlink from 'comlink'
import PreviewPartWorker from '~/core/workers/previewPartWorker.ts?worker'
import { WATER_FIELD_NAMES } from '~/core/water/distanceWasm'
import type { RasterSize } from '~/types/grid'
import type { WaterFields, WaterLook } from '~/types/water'
import type { PreviewPartWorkerApi } from '~/types/workers'

/** Shares of the time of the fields */
const FIELD_SHARES = { sdf: 0.5, toOcean: 0.25, toFresh: 0.25 }

/** A worker for one part. Opened before its input is there: a worker does not start while the thread that opens it is busy */
export interface PreviewPart {
  /** One call; a terminated worker never answers, so stop() and a crash reject the wait. Then the worker ends */
  run<T>(call: (remote: Comlink.Remote<PreviewPartWorkerApi>) => Promise<T>): Promise<T>
  /** When the input does not come */
  end(): void
}

export class PreviewParts {
  private running = new Set<(error: Error) => void>()

  open(): PreviewPart {
    const worker = new PreviewPartWorker()
    const remote = Comlink.wrap<PreviewPartWorkerApi>(worker)
    let fail!: (error: Error) => void
    const failed = new Promise<never>((_, reject) => { fail = reject })
    failed.catch(() => undefined)
    worker.addEventListener('error', e => fail(new Error(`Preview worker stopped: ${e.message || 'it could not be loaded'}`)))
    worker.addEventListener('messageerror', () => fail(new Error('Preview worker: message could not be read')))
    const end = () => {
      if (!this.running.delete(stop)) return
      remote[Comlink.releaseProxy]()
      worker.terminate()
    }
    const stop = (error: Error) => {
      fail(error)
      end()
    }
    this.running.add(stop)
    return { run: call => Promise.race([call(remote), failed]).finally(end), end }
  }

  /** The workers of the distance fields */
  openFields() {
    const parts = WATER_FIELD_NAMES.map(name => ({ name, part: this.open() }))
    return {
      /** `onShare`: called with the share done after each field */
      build: async (mask: Uint8Array, { width, height }: RasterSize, spacing: number, segments: Float32Array, onShare?: (share: number) => void): Promise<WaterFields> => {
        let share = 0
        const [sdf, toOcean, toFresh] = await Promise.all(parts.map(async ({ name, part }) => {
          const field = await part.run(w => w.field(name, mask, { width, height }, spacing, segments))
          onShare?.(share += FIELD_SHARES[name])
          return field
        })) as [Float32Array, Float32Array, Float32Array]
        return { sdf, toOcean, toFresh }
      },
      end: () => {
        for (const { part } of parts) part.end()
      },
    }
  }

  stop(error: Error) {
    for (const stop of [...this.running]) stop(error)
  }
}

/** The look of the rivers; shape and half are transferred */
export const lookIn = (part: PreviewPart) => (shape: Float32Array, half: Float32Array, sea: Uint8Array, { width, height }: RasterSize, spacing: number): Promise<WaterLook> =>
  part.run(w => w.look(Comlink.transfer(shape, [shape.buffer]), Comlink.transfer(half, [half.buffer]), sea, { width, height }, spacing))
