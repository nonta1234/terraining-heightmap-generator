/**
 * DL chunk worker (ADR 0009 / 0010): Upsampling (ADR 0029) and resampling of the fetched mosaics to the chunk grid, run stages 2–6 with the Wasm
 * port, crop the stored part (owned part plus the seam crossfade band) and write it to OPFS.
 * Several of these run in parallel; the fetch coordinator feeds them and terminates them on cancel.
 */
import * as Comlink from 'comlink'
import init from '~~/wasm/pipeline_lib/pkg'
import { seabedOnGrid, upsampleToGridWasm } from '~/core/grid/resampleWasm'
import { applySeabedDetail, seabedDetailOnGrid } from '~/core/water/seabedDetail'
import { correctionFromCoarse } from '~/core/water/depthCorrection'
import { buildWaterFieldsWasm } from '~/core/water/distanceWasm'
import { buildWaterLevel, buildWaterShape, sampleLevel } from '~/core/water/level'
import { buildThinWater, tightenThinShore } from '~/core/water/thin'
import { storedRange } from '~/core/dl/plan'
import { openDlDir, writeChunk } from '~/core/dl/opfs'
import { runChunkStages } from '~/core/dl/stages'
import type { ChunkTask } from '~/types/dl'
import type { WaterLevelFields } from '~/types/water'
import type { DlChunkWorkerApi } from '~/types/workers'

class DlChunkWorker implements DlChunkWorkerApi {
  private ready?: Promise<unknown>

  public async process(task: ChunkTask, onStep?: (step: string, done?: number) => void): Promise<{ ms: number }> {
    this.ready ??= init()
    await this.ready
    const t0 = performance.now()
    const { grid: g, chunk: c, nx, ny, blend, outer } = task
    onStep?.(task.gbs.steps > 0 ? 'upsampling' : 'resample')
    const dem = upsampleToGridWasm(task.dem, g, task.gbs, task.interpolation)
    const bathymetry = task.bathymetry ? seabedOnGrid(task.bathymetry, g) : null
    const sd = task.seabedDetail
    if (bathymetry && sd) applySeabedDetail(bathymetry, seabedDetailOnGrid(sd.fields, sd.nodes, g), sd.weights, bathymetry)
    // Water fields (the same code as the preview's assembleWater; heavy, so built here in parallel, in Wasm)
    onStep?.('water fields')
    const { mask, segments, freshShore, lines } = task.water
    const fields = buildWaterFieldsWasm(mask, g, g.spacing, segments)
    const thin = buildThinWater(freshShore, g, g.spacing)
    tightenThinShore(fields.sdf, mask, thin.banks, g, g.spacing)
    const input = { mask, heights: dem, fields, thin, lines, options: task.levelOptions, seaLevel: task.settings?.seaLevel ?? 0 }
    let fresh: WaterLevelFields
    if (task.level) {
      const shape = buildWaterShape(input, g, g.spacing)
      fresh = { ...shape, ...sampleLevel(task.level, g, shape.shape) }
    } else {
      fresh = buildWaterLevel(input, g, g.spacing)
    }
    const h = runChunkStages(dem, g, task.effects, task.erosion, {
      fields: {
        mask,
        sdf: fields.sdf,
        toOcean: fields.toOcean,
        ...fresh,
        correction: task.coarse ? correctionFromCoarse(task.coarse, g) : null,
        bathymetry,
      },
      settings: task.settings,
      table: task.table,
    }, onStep)
    // Stored part: within the padding since blend and outer ≤ padding
    const rx = storedRange(c.x, blend, nx, outer)
    const ry = storedRange(c.y, blend, ny, outer)
    const ox = g.padding + rx.ext0 - c.x.start
    const oy = g.padding + ry.ext0 - c.y.start
    const sw = rx.ext1 - rx.ext0
    const sh = ry.ext1 - ry.ext0
    const stored = new Float32Array(sw * sh)
    for (let y = 0; y < sh; y++) stored.set(h.subarray((oy + y) * g.width + ox, (oy + y) * g.width + ox + sw), y * sw)
    onStep?.('write')
    await writeChunk(await openDlDir(task.storage), task.fileName, stored)
    return { ms: performance.now() - t0 }
  }
}

Comlink.expose(new DlChunkWorker())
