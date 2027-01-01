import { PngStream } from '~~/wasm/png_lib/pkg'
import { prefetchWater, resolveWaterTiles } from '~/core/fetch/water'
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { CancelledError } from '~/core/fetch/scheduler'
import { ArchiveTiles } from '~/core/fetch/archiveTiles'
import type { FetchContext } from '~/core/fetch/context'
import { seabedDetailActive } from '~/core/water/seabedDetail'
import { encodeRow, encodeTransform } from './encode'
import { clearDlDir, openAppender, openDlDir, openOutDir, readFloats } from './opfs'
import { CS2_RING_M, composeWorldRow, playableGrid, playableMeans, ringWorldPixels } from './cs2'
import { dlPaddingMeters } from './padding'
import { BAND_SAMPLES, prefetchTerrain, prepareTerrain, renderOutput } from './renderOutput'
import type { OutputTerrain } from './renderOutput'
import { within } from '~/core/progress'
import { DL_BAR } from './progress'
import { getSource } from '~/core/sources/definitions'
import type { ArchiveCache } from './archiveCache'
import type { ChunkWorkerPool } from './chunkPool'
import type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult } from '~/types/dl'
import type { SampleGrid } from '~/types/grid'

/** Storage of the other files of a DL per output sample: its chunks and the assembled image (f32), the encoded file */
const WORK_BYTES_PER_SAMPLE = 12

/**
 * DL (ADR 0009 / 0013). Each output grid is made by renderOutput (chunks in parallel, seams blended) and assembled
 * band by band into an f32 image file in OPFS; CS2 makes the playable map first and puts its 4 × 4 means into the
 * world map rows. All outputs share one 16-bit scale, so the files are encoded (RAW or streamed PNG) after all
 * images are assembled. Memory stays at the chunks in flight plus one band. Cancelled by cancel() or a new buildPreviewDem
 */
export const runDownload = async (
  ctx: FetchContext,
  pool: ChunkWorkerPool,
  cache: ArchiveCache,
  job: DownloadJob,
  check: () => void,
  onProgress?: (p: DownloadProgress) => void,
): Promise<DownloadResult> => {
  const t0 = performance.now()
  const worldInput = { ...job.grid, previewResolution: Number.POSITIVE_INFINITY }
  const paddingMeters = dlPaddingMeters(job, createSampleGrid({ ...worldInput, paddingMeters: 0 }).spacing)
  const world = createSampleGrid({ ...worldInput, paddingMeters })
  // The ring beyond the playable edge must be complete as well: it is inside the padding, so add its width
  const playable = job.cs2 ? playableGrid(world, paddingMeters + CS2_RING_M) : null
  ctx.scheduler.startTally()
  // The water before everything else: few requests at a time (OpenFreeMap), so it runs through the whole DL, the world
  // map's tiles after the playable map's. One version of the tiles for every output and chunk of this DL
  const waterReady = resolveWaterTiles(ctx, job.waterSource, job.waterDetail, job.keys, check)
  void prefetchWater(ctx, playable ? [playable, world] : [world], waterReady)
  await ctx.initWasm()
  await clearDlDir(job.storage)
  const outDir = await openOutDir(job.storage)
  const aborted = pool.open()
  let archive: ArchiveTiles | null = null
  try {
    await cache.begin(job.storage, job.archiveCacheBytes, WORK_BYTES_PER_SAMPLE * (world.nx * world.ny + (playable ? playable.nx * playable.ny : 0)))
    const waterTiles = await waterReady
    const dir = await openDlDir(job.storage)
    const images: { name: string, file: string, nx: number, ny: number }[] = []
    const outputs: DownloadOutputStats[] = []
    let retries = 0
    let min = Infinity
    let max = -Infinity
    const range = (row: Float32Array) => {
      for (let i = 0; i < row.length; i++) {
        const v = row[i]!
        if (v < min) min = v
        if (v > max) max = v
      }
    }
    /** Output rows 0 … ny − 1 go to the image file (after `edit`), with the elevation range */
    const imageSink = async (name: string, { nx, ny }: SampleGrid, edit?: (row: Float32Array, y: number) => void) => {
      const file = `${name}.image.f32`
      images.push({ name, file, nx, ny })
      const out = await openAppender(dir, file)
      return {
        row(y: number, row: Float32Array) {
          if (y < 0 || y >= ny) return
          edit?.(row, y)
          range(row)
          out.append(row)
        },
        close: () => out.close(),
      }
    }
    const demSource = getSource(job.sourceId)
    if (demSource.archives) archive = new ArchiveTiles(ctx.scheduler, demSource, demSource.archives, cache)
    // The ceilings the Preview found (ADR 0018 §4): the playable map has its own
    const worldCap = job.zoomCaps?.world ?? demSource.maxZoom
    const playableCap = job.zoomCaps?.playable ?? demSource.maxZoom
    /** CS2: the world map's terrain, fetched while the playable map is processed */
    let worldTerrain: Promise<OutputTerrain> | undefined
    const fetchWorldAhead = () => {
      worldTerrain = prepareTerrain(ctx, world, worldCap, job, archive, check)
      // A failure is reported by the world map's own run, which waits for the same promise
      worldTerrain.then(t => prefetchTerrain(ctx, t.tiles, job, archive)).catch(() => undefined)
    }
    // The line of the whole DL: the outputs have equal parts of it (CS2: two of the same size)
    const outputCount = playable ? 2 : 1
    const render = async (output: string, grid: SampleGrid, outer: number, sink: (y: number, row: Float32Array) => void) => {
      const isPlayable = grid === playable
      const ahead = isPlayable ? { onFetched: fetchWorldAhead } : { terrain: () => worldTerrain }
      const part = (DL_BAR.encoding - DL_BAR.outputs) / outputCount
      const from = DL_BAR.outputs + part * outputs.length
      const onOutput = onProgress && ((p: DownloadProgress) => onProgress({ ...p, bar: within(p.bar, from, from + part) }))
      const o = await renderOutput(ctx, pool, output, grid, outer, isPlayable ? playableCap : worldCap, job, waterTiles, archive, check, aborted, sink, onOutput, ahead)
      outputs.push(o.stats)
      retries += o.retries
    }

    let cs2Ring: number | undefined
    if (playable) {
      const ring = ringWorldPixels(world, playable)
      cs2Ring = ring
      const outer = 4 * ring
      const means = playableMeans(world.nx, ring)
      const ps = await imageSink('heightmap', playable)
      try {
        // The ring rows feed the means only; the core rows also go to the image (outer samples cut off)
        await render('playable map', playable, outer, (y, row) => {
          means.addRow(y + outer, row)
          ps.row(y, row.subarray(outer, outer + playable.nx))
        })
      } finally {
        ps.close()
      }
      const ws = await imageSink('worldmap', world, (row, y) => composeWorldRow(row, y, world.nx, means, ring))
      try {
        await render('world map', world, 0, ws.row)
      } finally {
        ws.close()
      }
    } else {
      const hs = await imageSink('heightmap', world)
      try {
        await render('heightmap', world, 0, hs.row)
      } finally {
        hs.close()
      }
    }

    // 16 bit (big-endian) with one scale for all outputs (Ver2: min / max over the heightmap and the world map)
    const te = performance.now()
    const t = encodeTransform(job.encode, min, max)
    const files: DownloadResult['files'] = []
    for (const [i, im] of images.entries()) {
      const size = im.nx === im.ny ? `${im.nx}` : `${im.nx}x${im.ny}`
      const fileName = `${im.name}-${size}.${job.format}`
      const rows = Math.max(1, Math.floor(BAND_SAMPLES / im.nx))
      const out = await openAppender(outDir, fileName)
      const png = job.format === 'png' ? new PngStream(im.nx, im.ny, job.pngCompression === 'fast' ? 'Fast' : 'Best') : null
      try {
        for (let y0 = 0; y0 < im.ny; y0 += rows) {
          check()
          const encoded = (y: number) => (i + y / im.ny) / images.length
          const bar = within({ at: encoded(y0), upTo: encoded(Math.min(y0 + rows, im.ny)) }, DL_BAR.encoding, DL_BAR.cleanup)
          onProgress?.({ phase: 'encoding', output: im.name, cols: 1, chunks: [], step: `${Math.round(100 * y0 / im.ny)}%`, bar })
          const h = Math.min(rows, im.ny - y0)
          const heights = await readFloats(dir, im.file, y0 * im.nx, h * im.nx)
          const be = new Uint8Array(h * im.nx * 2)
          encodeRow(heights, be, 0, t)
          out.append(png ? png.push(be) : be)
        }
        if (png) out.append(png.finish())
      } finally {
        png?.free()
        out.close()
      }
      files.push({ name: fileName, file: await out.file() })
    }
    const now = performance.now()
    onProgress?.({ phase: 'done', output: '', cols: 1, chunks: [], step: '', bar: { at: DL_BAR.cleanup, upTo: DL_BAR.end } })
    const w = job.water
    const z = outputs[0]!.zoom
    return {
      files,
      sourceId: job.sourceId,
      min,
      max,
      outputs,
      cs2Ring,
      retries,
      paddingMeters,
      requests: ctx.scheduler.takeTally(),
      stages: [
        ...(z.reached > z.fetched ? [`upsampling x${2 ** (z.reached - z.fetched)}`] : []),
        ...(job.effects.blur.enabled && job.effects.blur.amount > 0 ? ['blur'] : []),
        ...(job.effects.sharpen.enabled && job.effects.sharpen.amount > 0 ? ['sharpen'] : []),
        ...(job.effects.noise.enabled && job.effects.noise.amplitude > 0 ? ['noise'] : []),
        ...(job.erosion?.hydraulic ? ['hydraulic'] : []),
        ...(job.erosion?.thermal ? ['thermal'] : []),
        ...(w ? ['water'] : []),
        ...(w?.depthPoints && w.depthPoints.some(p => p.depth !== 0) ? ['depth correction'] : []),
        ...(w?.bathymetry && seabedDetailActive(w.seabedDetail) ? ['seabed detail'] : []),
      ],
      ms: { total: now - t0, encode: now - te },
    }
  } finally {
    // A failed chunk ends the DL: release the waits of the other workers before terminating them
    pool.abort(new CancelledError())
    pool.close()
    ctx.scheduler.takeTally()
    archive?.close()
    // A failure here must not hide the DL's own result or error, nor leave the cache open: the next DL clears it again
    await clearDlDir(job.storage).catch((e: unknown) => {
      console.warn('Download: temporary files not removed:', e instanceof Error ? e.message : e)
    })
    await cache.end()
  }
}
