/**
 * One output grid of a DL (ADR 0009 / 0013): the chunks fetched here and run through the stages in the chunk workers,
 * then blended into rows. See renderOutput
 */
import * as Comlink from 'comlink'
import { allTiles, within } from '~/core/progress'
import { chunkFetchBar, chunksBar, chunkStepBar, OUTPUT_BAR } from './progress'
import { getSource, getSourceKey } from '~/core/sources/definitions'
import { chunkGrid } from '~/core/grid/sampleGrid'
import { AuthError, CancelledError } from '~/core/fetch/scheduler'
import type { ArchiveTiles } from '~/core/fetch/archiveTiles'
import type { FetchContext } from '~/core/fetch/context'
import { planTiles } from '~/core/fetch/plan'
import { demPlanMargin } from '~/core/grid/heightStep'
import { outputZoom } from '~/core/grid/zoom'
import { assembleDem } from '~/core/fetch/dem'
import { settleZoom } from '~/core/fetch/region'
import { rasterizeWater } from '~/core/fetch/water'
import { assembleBathymetry, seabedDetailOf } from '~/core/fetch/bathymetry'
import { coarseCorrection, correctionNodes } from '~/core/water/depthCorrection'
import { seabedDetailActive, seabedDetailNeed } from '~/core/water/seabedDetail'
import { cropLevel } from '~/core/water/level'
import { profileTable } from '~/core/water/profile'
import { axisWeight, blendSamples, planChunks, storedRange } from './plan'
import { readFloats, openDlDir } from './opfs'
import { chunkTaskBuffers } from './chunkTask'
import { chunkBytes, memoryBudget, parallelChunks } from './budget'
import type { ChunkWorkerPool } from './chunkPool'
import type { BarPosition } from '~/types/progress'
import type { Chunk, ChunkTask, DownloadJob, DownloadOutputStats, DownloadProgress, DownloadWater, WaterSurface } from '~/types/dl'
import type { DemProgress, TileCoord, TileCount, WaterTiles } from '~/types/fetch'
import type { SampleGrid, TerrainZoom } from '~/types/grid'
import type { WaterStageSettings } from '~/types/water'

/** DL pass 2 and encoding: samples per band (64 MB of f32) */
export const BAND_SAMPLES = 16 * 1024 * 1024
/** DL: attempts after the first for a failed chunk (ADR 0013) */
const MAX_CHUNK_RETRIES = 2

/** Water stage settings of a chunk from the DL's water settings */
const waterSettings = (w: DownloadWater, seaLevel: number, spacing: number): WaterStageSettings => ({
  seaLevel,
  depthOcean: w.depthOcean,
  depthFresh: w.depthFresh,
  widthOcean: w.ocean.waterWidth,
  widthFresh: w.fresh.waterWidth,
  landWidthOcean: w.ocean.landWidth,
  landWidthFresh: w.fresh.landWidth,
  landOffset: w.landOffset,
  useBathymetry: w.bathymetry !== null,
  spacing,
})

/** Decoded tiles fetched ahead (512 px: 1 MB each; the cache holds 256 MB) */
const MAX_TILES_AHEAD = 200

/** Terrain zoom and tiles of one output, settled and grouped into ranges */
export interface OutputTerrain {
  zoom: TerrainZoom
  tiles: TileCoord[]
}

/** Settle the terrain zoom of an output and plan its tiles: before its chunks, or ahead while another output is processed */
export const prepareTerrain = async (
  ctx: FetchContext,
  whole: SampleGrid,
  maxZoom: number,
  job: DownloadJob,
  archive: ArchiveTiles | null,
  check: () => void,
  onSettle?: (share: number) => void,
): Promise<OutputTerrain> => {
  const source = getSource(job.sourceId)
  const wanted = outputZoom(whole, maxZoom, source, job.upsampling)
  // One zoom for the whole output: lower while land tiles are missing at it (regional zooms, region.ts). The
  // tiles fetched here are the chunks' (cached)
  const fetched = await settleZoom(ctx, source, whole, wanted.fetched, check, archive, onSettle)
  const zoom = fetched < wanted.fetched ? outputZoom(whole, fetched - job.upsampling.fetchZoomOffset, source, job.upsampling) : wanted
  const { tiles } = planTiles(whole, fetched, source.tileSize, demPlanMargin(source, zoom), job.interpolation)
  // Neighbouring tiles of the whole output share a byte range, whichever chunks they belong to
  await archive?.plan(tiles)
  return { zoom, tiles }
}

/**
 * Fetch the terrain of an output ahead of its chunks: the archive's ranges into its scratch file, or the tiles into the
 * cache. Never rejects: failures are left to the chunks
 */
export const prefetchTerrain = async (ctx: FetchContext, tiles: TileCoord[], job: DownloadJob, archive: ArchiveTiles | null): Promise<void> => {
  const source = getSource(job.sourceId)
  const key = getSourceKey(source, job.keys)
  // No more than the cache holds beside the tiles in use: the first ones would be gone again
  const ahead = archive ? tiles : tiles.slice(0, MAX_TILES_AHEAD)
  await Promise.allSettled(ahead.map(async (t) => {
    if (archive) return archive.prefetch(t)
    const k = `${source.id}/${t.z}/${t.x}/${t.y}`
    if (!ctx.cache.get(k)) await ctx.loadRasterTile(source, k, source.url(t.z, t.x, t.y, key))
  }))
}

/**
 * One output grid of a DL. Pass 1: chunks in parallel; this worker fetches each chunk (one scheduler keeps the API
 * limits) and a chunk worker resamples, runs stages 2–6 and writes its stored part to OPFS. A failed chunk is run
 * again on a new worker (MAX_CHUNK_RETRIES; not after an auth error or a cancel); the other chunks keep their files.
 * Pass 2: weighted sum of the chunks (crossfade at the seams; weight 1 on owned samples without it), band by band;
 * each row is handed to `sink` in order, then reused
 */
export const renderOutput = async (
  ctx: FetchContext,
  pool: ChunkWorkerPool,
  output: string,
  whole: SampleGrid,
  /** The map range, which the depth points lie in: the world map's, also for the playable map of CS2 */
  range: Pick<SampleGrid, 'sizeKm' | 'heightKm'>,
  /** Zoom ceiling of this output (zoomCaps) */
  maxZoom: number,
  job: DownloadJob,
  /** Water tiles of the whole DL (resolveWaterTiles) */
  waterTiles: WaterTiles,
  /** Of the whole DL; null without water stages */
  surface: WaterSurface | null,
  /** The terrain tiles come from the source's archives (null: from its tile URL) */
  archive: ArchiveTiles | null,
  check: () => void,
  aborted: Promise<never>,
  sink: (y: number, row: Float32Array) => void,
  onProgress?: (p: DownloadProgress) => void,
  ahead: {
    /** The terrain of this output, when it was prepared ahead */
    terrain?: () => Promise<OutputTerrain> | undefined
    /** Every chunk has its data: the network is free */
    onFetched?: () => void
  } = {},
): Promise<{ stats: DownloadOutputStats, retries: number }> => {
  const plan = planChunks(whole.nx, whole.ny, job.maxChunk)
  const chunkSize = { width: plan.coreX + 2 * whole.padding, height: plan.coreY + 2 * whole.padding }
  const parallel = parallelChunks(chunkSize, plan.chunks.length, job.parallel, job.mobile)
  const states: DownloadProgress['chunks'] = plan.chunks.map(() => 'waiting')
  const steps = new Map<number, string>()
  /** Progress line: the chunks started and not done, with how far each is */
  const bars = new Map<number, BarPosition>()
  let zoom: OutputTerrain['zoom'] | undefined = undefined
  let tileReport = 0
  const report = (phase: DownloadProgress['phase'], bar: BarPosition, step?: string) => onProgress?.({
    phase,
    output,
    cols: plan.cols,
    chunks: [...states],
    step: step ?? [...steps].map(([i, st]) => `#${i} ${st}`).join(', '),
    bar,
    zoom,
  })
  const reportChunks = () => {
    const done = states.filter(s => s === 'done' || s === 'retried').length
    report('chunks', within(chunksBar(done, bars.values(), plan.chunks.length), OUTPUT_BAR.chunks, OUTPUT_BAR.assembling))
  }
  report('preparing', { at: 0, upTo: OUTPUT_BAR.check })
  const w = job.water
  const coarse = w?.depthPoints && w.depthPoints.some(p => p.depth !== 0) ? { values: coarseCorrection(w.depthPoints, range), nodes: correctionNodes(range, whole) } : null
  const table = w ? profileTable(w.ocean, w.fresh) : new Float32Array(0)
  const bathymetrySource = w?.bathymetry ?? null
  // Seabed detail: one field over this output's range, upsampled by each chunk (no padding, no seams)
  const seabedDetail = w && bathymetrySource && seabedDetailActive(w.seabedDetail)
    ? { ...(await seabedDetailOf(ctx, whole, bathymetrySource, job.keys, check, seabedDetailNeed(w.seabedDetail))), weights: w.seabedDetail }
    : null
  const { nx, ny } = whole
  const eroding = !!job.erosion && (job.erosion.hydraulic || job.erosion.thermal)
  const blend = eroding ? blendSamples(plan, whole.spacing, whole.padding) : 0
  const settled = (share: number) => report('preparing', within({ at: share, upTo: share }, OUTPUT_BAR.check, OUTPUT_BAR.chunks))
  const terrain = await (ahead.terrain?.() ?? prepareTerrain(ctx, whole, maxZoom, job, archive, check, settled))
  zoom = terrain.zoom
  check()
  let fetchMs = 0
  const fetched = new Set<number>()
  let stagesMs = 0
  let retries = 0
  let rasterizeMs = 0
  const timeline: DownloadOutputStats['timeline'] = []
  const tp = performance.now()
  const sec = (t: number) => Math.round((t - tp) / 100) / 10

  const dir = await openDlDir(job.storage)
  const prefix = output.replace(/\W+/g, '_')
  const name = (c: Chunk) => `${prefix}_${c.row}_${c.col}.f32`
  pool.start(parallel)
  let next = 0
  let failed = false

  // A chunk run again stays 'retrying' until it is done (its refetch is quick from the cache), then 'retried'
  const processChunk = async (slot: number, c: Chunk, attempt: number) => {
    if (attempt === 0) states[c.index] = 'fetching'
    reportChunks()
    const g = chunkGrid(whole, c.x.start, c.y.start, plan.coreX, plan.coreY)
    const tf = performance.now()
    // Its tiles, all together: the terrain's, the water's and the seabed's (user decision 2026-12-30)
    let demTiles: DemProgress | undefined
    let waterCount: TileCount | undefined
    let seabedCount: TileCount | undefined
    const reportTiles = () => {
      bars.set(c.index, chunkFetchBar(allTiles(demTiles, bathymetrySource ? [waterCount, seabedCount] : [waterCount])))
      // Tiles may come many at a time (from the cache): a report every 100 ms is enough
      const now = performance.now()
      if (now - tileReport < 100) return
      tileReport = now
      reportChunks()
    }
    const [dem, water, bathymetry] = await Promise.all([
      assembleDem(ctx, g, job.sourceId, job.keys, terrain.zoom, check, { keepMosaic: true, interpolation: job.interpolation, archive, onProgress: (p) => {
        demTiles = p
        reportTiles()
      } }),
      rasterizeWater(ctx, g, waterTiles, job.lineClasses, check, (n) => {
        waterCount = n
        reportTiles()
      }),
      bathymetrySource
        ? assembleBathymetry(ctx, g, bathymetrySource, job.keys, check, true, (n) => {
            seabedCount = n
            reportTiles()
          })
        : null,
    ])
    check()
    const tProcess = performance.now()
    fetchMs += tProcess - tf
    rasterizeMs += water.stats.rasterizeMs
    if (!fetched.has(c.index)) {
      fetched.add(c.index)
      if (fetched.size === plan.chunks.length) ahead.onFetched?.()
    }
    if (attempt === 0) states[c.index] = 'processing'
    bars.set(c.index, chunkStepBar('upsampling', eroding))
    reportChunks()
    const task: ChunkTask = {
      chunk: c,
      grid: g,
      nx,
      ny,
      blend,
      storage: job.storage,
      fileName: name(c),
      dem: dem.mosaic!,
      gbs: { ...job.upsampling, steps: terrain.zoom.reached - terrain.zoom.fetched },
      interpolation: job.interpolation,
      bathymetry: bathymetry?.mosaic ?? null,
      water: water.raster,
      level: surface && cropLevel(surface.level, g),
      levelOptions: { thinWater: !!w?.thinWater, waterLines: !!w?.waterLines, lineWidth: w?.lineWidth ?? 0 },
      coarse,
      seabedDetail,
      settings: w && surface ? waterSettings(w, surface.seaLevel, g.spacing) : null,
      table,
      effects: job.effects,
      erosion: job.erosion,
    }
    const worker = pool.get(slot)
    const out = await Promise.race([
      worker.remote.process(Comlink.transfer(task, chunkTaskBuffers(task)), Comlink.proxy((step: string, done?: number) => {
        // A message of the worker may come after its result
        if (!bars.has(c.index)) return
        steps.set(c.index, step)
        bars.set(c.index, chunkStepBar(step, eroding, done))
        reportChunks()
      })),
      worker.crashed,
      aborted,
    ])
    check()
    timeline.push({ chunk: c.index, slot, fetch: [sec(tf), sec(tProcess)], process: [sec(tProcess), sec(performance.now())] })
    stagesMs += out.ms
    steps.delete(c.index)
    bars.delete(c.index)
    states[c.index] = attempt === 0 ? 'done' : 'retried'
    reportChunks()
  }

  const runChunk = async (slot: number, c: Chunk) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await processChunk(slot, c, attempt)
        return
      } catch (error) {
        if (error instanceof AuthError || error instanceof CancelledError || failed || attempt >= MAX_CHUNK_RETRIES) throw error
        check()
        retries++
        states[c.index] = 'retrying'
        steps.set(c.index, `retry ${attempt + 1} (${error instanceof Error ? error.message : String(error)})`)
        reportChunks()
        // The worker may be broken (crash, out of memory): run the chunk again on a new one
        pool.replace(slot)
      }
    }
  }

  // Each worker takes the next chunk when it is free; fetching of a chunk overlaps the stages of the others
  await Promise.all(pool.slots().map(async (slot) => {
    while (!failed && next < plan.chunks.length) {
      const c = plan.chunks[next++]!
      try {
        await runChunk(slot, c)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }))
  pool.stop()

  // Pass 2, band by band: rows [b0, b1) of the image, each chunk adds its weighted rows
  const ta = performance.now()
  const rows = Math.max(1, Math.floor(BAND_SAMPLES / nx))
  const band = new Float32Array(rows * nx)
  const ranges = plan.chunks.map((c) => {
    const rx = storedRange(c.x, blend, nx)
    const ry = storedRange(c.y, blend, ny)
    const sw = rx.ext1 - rx.ext0
    const wx = new Float64Array(sw)
    for (let x = 0; x < sw; x++) wx[x] = axisWeight(c.x, blend, nx, rx.ext0 + x)
    return { c, rx, ry, sw, wx }
  })
  for (let b0 = 0; b0 < ny; b0 += rows) {
    check()
    report('assembling', within({ at: b0 / ny, upTo: Math.min(1, (b0 + rows) / ny) }, OUTPUT_BAR.assembling, 1), `${Math.round(100 * b0 / ny)}%`)
    const b1 = Math.min(b0 + rows, ny)
    band.fill(0)
    for (const { c, rx, ry, sw, wx } of ranges) {
      const y0 = Math.max(b0, ry.ext0)
      const y1 = Math.min(b1, ry.ext1)
      if (y0 >= y1) continue
      const stored = await readFloats(dir, name(c), (y0 - ry.ext0) * sw, (y1 - y0) * sw)
      for (let y = y0; y < y1; y++) {
        const wy = axisWeight(c.y, blend, ny, y)
        if (wy === 0) continue
        const src = (y - y0) * sw
        const dst = (y - b0) * nx + rx.ext0
        for (let x = 0; x < sw; x++) {
          const wt = wy * wx[x]!
          if (wt !== 0) band[dst + x]! += wt * stored[src + x]!
        }
      }
    }
    for (let y = b0; y < b1; y++) sink(y, band.subarray((y - b0) * nx, (y - b0 + 1) * nx))
  }
  check()
  return {
    retries,
    stats: {
      retries,
      output,
      nx,
      ny,
      spacing: whole.spacing,
      chunks: plan.chunks.length,
      coreX: plan.coreX,
      coreY: plan.coreY,
      padding: whole.padding,
      zoom,
      parallel,
      memory: { perChunk: chunkBytes(chunkSize), budget: memoryBudget(job.mobile) },
      blend,
      ms: { fetch: fetchMs, stages: stagesMs, assemble: performance.now() - ta },
      rasterizeMs,
      timeline,
    },
  }
}
