import { PngStream } from '~~/wasm/png_lib/pkg'
import { resolveWaterTiles } from '~/core/fetch/water'
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { CancelledError } from '~/core/fetch/scheduler'
import { ArchiveTiles } from '~/core/fetch/archiveTiles'
import type { FetchContext } from '~/core/fetch/context'
import { seabedDetailActive } from '~/core/water/seabedDetail'
import { encodeRow, encodeTransform } from './encode'
import { clearDlDir, openAppender, openDlDir, openOutDir, openScratch, readFloats } from './opfs'
import { CS2_RING_M, composeWorldRow, playableGrid, playableMeans, ringWorldPixels } from './cs2'
import { dlPaddingMeters } from './padding'
import { BAND_SAMPLES, renderOutput } from './renderOutput'
import { getSource } from '~/core/sources/definitions'
import type { ChunkWorkerPool } from './chunkPool'
import type { DownloadJob, DownloadOutputStats, DownloadProgress, DownloadResult } from '~/types/dl'
import type { SampleGrid } from '~/types/grid'

/**
 * DL (ADR 0009 / 0013). Each output grid is made by renderOutput (chunks in parallel, seams blended) and assembled
 * band by band into an f32 image file in OPFS; CS2 makes the playable map first and puts its 4 × 4 means into the
 * world map rows. All outputs share one 16-bit scale, so the files are encoded (RAW or streamed PNG) after all
 * images are assembled. Memory stays at the chunks in flight plus one band. Cancelled by cancel() or a new buildPreviewDem
 */
export const runDownload = async (
  ctx: FetchContext,
  pool: ChunkWorkerPool,
  job: DownloadJob,
  check: () => void,
  onProgress?: (p: DownloadProgress) => void,
): Promise<DownloadResult> => {
  const t0 = performance.now()
  await ctx.initWasm()
  await clearDlDir(job.storage)
  const outDir = await openOutDir(job.storage)
  const aborted = pool.open()
  const worldInput = { ...job.grid, previewResolution: job.grid.outputResolution }
  const paddingMeters = dlPaddingMeters(job, createSampleGrid({ ...worldInput, paddingMeters: 0 }).spacing)
  const world = createSampleGrid({ ...worldInput, paddingMeters })
  ctx.scheduler.startTally()
  let archive: ArchiveTiles | null = null
  try {
    // One version of the water tiles for every output and chunk of this DL
    const waterTiles = await resolveWaterTiles(ctx, job.waterSource, job.keys, check)
    const dir = await openDlDir(job.storage)
    const images: { name: string, file: string, n: number }[] = []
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
    /** Output rows 0 … n − 1 go to the image file (after `edit`), with the elevation range */
    const imageSink = async (name: string, n: number, edit?: (row: Float32Array, y: number) => void) => {
      const file = `${name}.image.f32`
      images.push({ name, file, n })
      const out = await openAppender(dir, file)
      return {
        row(y: number, row: Float32Array) {
          if (y < 0 || y >= n) return
          edit?.(row, y)
          range(row)
          out.append(row)
        },
        close: () => out.close(),
      }
    }
    const demSource = getSource(job.sourceId)
    if (demSource.archives) archive = new ArchiveTiles(ctx.scheduler, demSource, demSource.archives, await openScratch(dir, 'tiles.bin'))
    const render = async (output: string, grid: SampleGrid, outer: number, sink: (y: number, row: Float32Array) => void) => {
      // The ceilings the Preview found (ADR 0018 §4): the playable map has its own
      const maxZoom = (output === 'playable map' ? job.zoomCaps?.playable : job.zoomCaps?.world) ?? demSource.maxZoom
      const o = await renderOutput(ctx, pool, output, grid, outer, maxZoom, job, waterTiles, archive, check, aborted, sink, onProgress)
      outputs.push(o.stats)
      retries += o.retries
    }

    let cs2Ring: number | undefined
    if (job.cs2) {
      // The ring beyond the playable edge must be complete as well: it is inside the padding, so add its width
      const playable = playableGrid(world, paddingMeters + CS2_RING_M)
      const ring = ringWorldPixels(world, playable)
      cs2Ring = ring
      const outer = 4 * ring
      const means = playableMeans(world.n, ring)
      const ps = await imageSink('heightmap', playable.n)
      try {
        // The ring rows feed the means only; the core rows also go to the image (outer samples cut off)
        await render('playable map', playable, outer, (y, row) => {
          means.addRow(y + outer, row)
          ps.row(y, row.subarray(outer, outer + playable.n))
        })
      } finally {
        ps.close()
      }
      const ws = await imageSink('worldmap', world.n, (row, y) => composeWorldRow(row, y, world.n, means, ring))
      try {
        await render('world map', world, 0, ws.row)
      } finally {
        ws.close()
      }
    } else {
      const hs = await imageSink('heightmap', world.n)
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
    for (const im of images) {
      const fileName = `${im.name}-${im.n}.${job.format}`
      const rows = Math.max(1, Math.floor(BAND_SAMPLES / im.n))
      const out = await openAppender(outDir, fileName)
      const png = job.format === 'png' ? new PngStream(im.n, im.n, job.pngCompression === 'fast' ? 'Fast' : 'Best') : null
      try {
        for (let y0 = 0; y0 < im.n; y0 += rows) {
          check()
          onProgress?.({ phase: 'encoding', output: im.name, cols: 1, chunks: [], step: `${Math.round(100 * y0 / im.n)}%` })
          const h = Math.min(rows, im.n - y0)
          const heights = await readFloats(dir, im.file, y0 * im.n, h * im.n)
          const be = new Uint8Array(h * im.n * 2)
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
    onProgress?.({ phase: 'done', output: '', cols: 1, chunks: [], step: '' })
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
        ...(z.target > z.fetched ? [`oversampling x${2 ** (z.target - z.fetched)}`] : []),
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
    await clearDlDir(job.storage)
  }
}
