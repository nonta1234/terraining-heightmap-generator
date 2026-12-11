/**
 * DL chunk worker (ADR 0009 / 0010): GBS Oversampling (ADR 0011), resample the fetched mosaics to the chunk grid, run stages 2–6 with the Wasm
 * port, crop the stored part (owned part plus the seam crossfade band) and write it to OPFS.
 * Several of these run in parallel; the fetch coordinator feeds them and terminates them on cancel.
 */
import * as Comlink from 'comlink'
import init from '~~/wasm/pipeline_lib/pkg'
import { resampleToGridWasm, seabedOnGrid, subdivideMosaicWasm } from '~/core/grid/resampleWasm'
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
    if (bathymetry && sd) applySeabedDetail(bathymetry, seabedDetailOnGrid(sd.fields, sd.size, g), sd.weights, bathymetry)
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
    await writeChunk(await openDlDir(task.storage), task.fileName, stored)
    return { ms: performance.now() - t0 }
  }
}

Comlink.expose(new DlChunkWorker())
export type DlChunkWorkerType = InstanceType<typeof DlChunkWorker>
