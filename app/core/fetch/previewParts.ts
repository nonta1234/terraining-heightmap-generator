/**
 * The parts of a Preview that do not need each other, each in a worker of its own (2026-12-31): the blocks of the terrain
 * (2027-01-01), the distance fields of the water meanwhile, the surface of the water with the look of the rivers beside it
 * (levelPart.ts), and the land cover. So the coordinator stays free to take what is done and hand it on. A worker ends
 * with its part, since its Wasm memory never shrinks
 */
import * as Comlink from 'comlink'
import PreviewPartWorker from '~/core/workers/previewPartWorker.ts?worker'
import { WATER_FIELD_NAMES } from '~/core/water/distanceWasm'
import { putBlock, upsampleBlocks } from '~/core/grid/resampleWasm'
import type { GbsParams, Interpolation, Mosaic, RasterSize, SampleGrid } from '~/types/grid'
import type { WaterFields, WaterLook } from '~/types/water'
import type { PreviewPartWorkerApi } from '~/types/workers'

/** Shares of the time of the fields */
const FIELD_SHARES = { sdf: 0.5, toOcean: 0.25, toFresh: 0.25 }

/** Workers for the blocks of the terrain at most: two more gained little (0.22 -> 0.17 s in Node), and the distance fields run beside them */
const TERRAIN_WORKERS = 4

/** A worker for one part. Opened before its input is there: a worker does not start while the thread that opens it is busy */
export interface PreviewPart<Api = PreviewPartWorkerApi> {
  /** One call; a terminated worker never answers, so stop() and a crash reject the wait. Then the worker ends */
  run<T>(call: (remote: Comlink.Remote<Api>) => Promise<T>): Promise<T>
  /** The same for a worker with more to come: it goes on until end() */
  keep<T>(call: (remote: Comlink.Remote<Api>) => Promise<T>): Promise<T>
  /** When the input does not come */
  end(): void
}

export class PreviewParts {
  private running = new Set<(error: Error) => void>()

  open<Api = PreviewPartWorkerApi>(worker: Worker = new PreviewPartWorker()): PreviewPart<Api> {
    const remote = Comlink.wrap<Api>(worker)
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
    const keep = <T>(call: (remote: Comlink.Remote<Api>) => Promise<T>) => Promise.race([call(remote), failed])
    return { run: call => keep(call).finally(end), keep, end }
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

  /** The workers of the terrain; to be ended */
  openTerrain() {
    const count = Math.min(Math.max((navigator.hardwareConcurrency || 4) - 2, 1), TERRAIN_WORKERS)
    const parts = Array.from({ length: count }, () => this.open())
    // A failure shows at the first block
    for (const part of parts) part.keep(w => w.warm()).catch(() => undefined)
    return {
      /** As upsampleToGridWasm. A mosaic without steps to smooth and Upsampling is transferred */
      upsample: async (mosaic: Mosaic, grid: SampleGrid, gbs: GbsParams, interpolation: Interpolation): Promise<Float32Array> => {
        const blocks = upsampleBlocks(mosaic, grid, gbs, interpolation)
        let out: Float32Array | undefined
        await Promise.all(parts.map(part => part.keep(async (w) => {
          for (let next = blocks.next(); !next.done; next = blocks.next()) {
            const { part: source, ...block } = next.value
            const heights = await w.terrain(Comlink.transfer({ ...block, part: source }, [source.data.buffer as ArrayBuffer]))
            if (heights.length === grid.width * grid.height) out = heights
            else putBlock(out ??= new Float32Array(grid.width * grid.height), block, heights)
          }
        })))
        return out!
      },
      end: () => {
        for (const part of parts) part.end()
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
