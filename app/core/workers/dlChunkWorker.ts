/**
 * DL chunk worker (ADR 0009 / 0010): GBS Oversampling (ADR 0011), resample the fetched mosaics to the chunk grid, run stages 2–6 with the Wasm
 * port, crop the stored part (owned part plus the seam crossfade band) and write it to OPFS.
 * Several of these run in parallel; the fetch coordinator feeds them and terminates them on cancel.
 */
import * as Comlink from 'comlink'
import init from '~~/wasm/pipeline_lib/pkg'
import { resampleToGridWasm, seabedOnGrid, subdivideMosaicWasm } from '~/core/proxy/resampleWasm'
import { applySeabedDetail, seabedDetailOnGrid } from '~/core/water/seabedDetail'
import { correctionFromCoarse } from '~/core/water/depthCorrection'
import { buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildLineDistance, buildThinWater } from '~/core/water/thin'
import { storedRange } from '~/core/dl/plan'
import { openDlDir, writeChunk } from '~/core/dl/opfs'
import { runChunkStages } from '~/core/dl/stages'
import type { ChunkTask } from '~/core/dl/chunkTask'

class DlChunkWorker {
  private ready?: Promise<unknown>

  /**
   * Development (Safari check): Wasm init, OPFS sync access in a nested worker, and how far a Wasm memory can grow
   * here (256 MB steps up to 4 GB)
   */
  public async envCheck() {
    const out: { wasm: string, opfs: string, wasmMemoryMB: number } = { wasm: '', opfs: '', wasmMemoryMB: 0 }
    try {
      this.ready ??= init()
      await this.ready
      out.wasm = 'ok'
    } catch (e) {
      out.wasm = (e as Error).message || String(e)
    }
    try {
      const dir = await openDlDir()
      const file = await dir.getFileHandle('env-check-nested.bin', { create: true })
      const handle = await file.createSyncAccessHandle()
      try {
        handle.write(new Uint8Array([1, 2, 3, 4]), { at: 0 })
        const size: unknown = handle.getSize()
        out.opfs = typeof size === 'number' ? `ok (sync, ${size} bytes)` : `async API (getSize returned ${Object.prototype.toString.call(size)})`
      } finally {
        handle.close()
      }
      await dir.removeEntry('env-check-nested.bin')
    } catch (e) {
      out.opfs = (e as Error).message || String(e)
    }
    const step = 4096 // pages of 64 KB = 256 MB
    try {
      const memory = new WebAssembly.Memory({ initial: 1, maximum: 65536 })
      let pages = 1
      while (pages + step <= 65536) {
        try {
          memory.grow(step)
          pages += step
        } catch {
          break
        }
      }
      out.wasmMemoryMB = Math.round((pages * 65536) / 1048576)
    } catch (e) {
      out.wasmMemoryMB = -1
      out.opfs += ` / memory test: ${(e as Error).message}`
    }
    return out
  }

  public async process(task: ChunkTask, onStep?: (step: string) => void): Promise<{ ms: number }> {
    this.ready ??= init()
    await this.ready
    const t0 = performance.now()
    const { grid: g, chunk: c, n, blend, outer } = task
    if (task.gbs.steps > 0) onStep?.('oversampling')
    const mosaic = subdivideMosaicWasm(task.dem, task.gbs.steps, task.gbs)
    onStep?.('resample')
    const dem = resampleToGridWasm(mosaic, g)
    const bathymetry = task.bathymetry ? seabedOnGrid(task.bathymetry, g) : null
    const sd = task.seabedDetail
    if (bathymetry && sd) applySeabedDetail(bathymetry, seabedDetailOnGrid(sd.detail, sd.size, g), sd.strength, bathymetry)
    // Water fields (the same code as the preview's assembleWater; heavy, so built here in parallel, in Wasm)
    onStep?.('water fields')
    const { mask, segments, freshShore, lines } = task.water
    const fields = buildWaterFieldsWasm(mask, g.side, g.spacing, segments)
    const thin = buildThinWater(freshShore, g.side, g.spacing)
    const h = runChunkStages(dem, g, c.index, task.effects, task.erosion, {
      fields: {
        mask,
        sdf: fields.sdf,
        toOcean: fields.toOcean,
        toFresh: fields.toFresh,
        estuary: fields.estuary,
        thinDist: thin.thinDist,
        thinHalf: thin.thinHalf,
        lineDist: buildLineDistance(lines, g.side, g.spacing),
        correction: task.coarse ? correctionFromCoarse(task.coarse, g) : null,
        bathymetry,
      },
      settings: task.settings,
      table: task.table,
    }, onStep)
    // Stored part: within the padding since blend and outer ≤ padding
    const rx = storedRange(c.x, blend, n, outer)
    const ry = storedRange(c.y, blend, n, outer)
    const ox = g.padding + rx.ext0 - c.x.start
    const oy = g.padding + ry.ext0 - c.y.start
    const sw = rx.ext1 - rx.ext0
    const sh = ry.ext1 - ry.ext0
    const stored = new Float32Array(sw * sh)
    for (let y = 0; y < sh; y++) stored.set(h.subarray((oy + y) * g.side + ox, (oy + y) * g.side + ox + sw), y * sw)
    onStep?.('write')
    await writeChunk(await openDlDir(), task.fileName, stored)
    return { ms: performance.now() - t0 }
  }
}

Comlink.expose(new DlChunkWorker())
export type DlChunkWorkerType = InstanceType<typeof DlChunkWorker>
