/**
 * The resident fetch coordinator (ADR 0010): one worker that owns the shared fetch state (FetchContext) and runs the
 * preview's fetches and the DL. The work itself is in core/fetch (dem, water, bathymetry) and core/dl (download); this
 * worker exposes it and cancels it: buildPreviewDem and cancel() cancel everything in flight, a DL included
 */
import * as Comlink from 'comlink'
import { createSampleGrid } from '~/core/grid/sampleGrid'
import { outputZoom, previewZoom } from '~/core/grid/zoom'
import { getSource, getWaterSource } from '~/core/sources/definitions'
import { settleZoom, zoomCaps } from '~/core/fetch/region'
import { CancelledError } from '~/core/fetch/scheduler'
import { FetchContext } from '~/core/fetch/context'
import { assembleDem, prefetchDem } from '~/core/fetch/dem'
import { planTiles } from '~/core/fetch/plan'
import { demPlanMargin } from '~/core/grid/heightStep'
import { assembleWater, prefetchWater, resolveWaterTiles, waterBuffers } from '~/core/fetch/water'
import { findSeaLevel } from '~/core/water/seaLevel'
import { assembleBathymetry, seabedDetailOf } from '~/core/fetch/bathymetry'
import { assembleLandCover } from '~/core/fetch/landCover'
import { buildLevelIn, openLevel } from '~/core/fetch/levelPart'
import { ArchiveCache } from '~/core/dl/archiveCache'
import { ChunkWorkerPool } from '~/core/dl/chunkPool'
import { runDownload } from '~/core/dl/download'
import type { PreviewPart } from '~/core/fetch/previewParts'
import type { DownloadJob, DownloadProgress, DownloadResult } from '~/types/dl'
import type { BathymetryRequest, BathymetryResult, LandCoverRequest, LandCoverResult, PreviewDemProgress, PreviewDemRequest, PreviewDemResult, SeabedDetailRequest, SeabedDetailResult, TileCount, WaterRequest, WaterResult } from '~/types/fetch'
import type { SampleGrid } from '~/types/grid'
import type { FetchCoordinatorWorkerApi, WaterLevelWorkerApi } from '~/types/workers'

class FetchCoordinatorWorker implements FetchCoordinatorWorkerApi {
  private ctx = new FetchContext()
  private chunks = new ChunkWorkerPool()
  private archiveCache = new ArchiveCache()
  private generation = 0
  /**
   * A copy of the preview DEM being built, for the water surface of the same Preview (buildWater); undefined if it fails.
   * Kept until buildWater takes it or the next Preview starts
   */
  private demCopy?: { generation: number, heights: Promise<Float32Array | undefined> }

  /** Drop the queue and abort running requests (Preview pressed again, range changed); stops a running DL */
  public cancel() {
    this.generation++
    this.ctx.scheduler.cancel()
    this.ctx.parts.stop(new CancelledError())
    this.chunks.stop()
    this.chunks.abort(new CancelledError())
  }

  /** A check that throws CancelledError once cancel() or a new buildPreviewDem has run */
  private canceller() {
    const generation = this.generation
    return () => {
      if (generation !== this.generation) throw new CancelledError()
    }
  }

  public async buildPreviewDem(
    request: PreviewDemRequest,
    onProgress?: (p: PreviewDemProgress) => void,
    onInterim?: (r: PreviewDemResult) => void,
  ): Promise<PreviewDemResult> {
    this.cancel()
    const check = this.canceller()
    const grid = createSampleGrid(request.grid)
    let keep!: (heights: Float32Array | undefined) => void
    this.demCopy = { generation: this.generation, heights: new Promise((resolve) => { keep = resolve }) }
    try {
      const result = await this.assemblePreviewDem(request, grid, check, onProgress, onInterim)
      keep(result.data.slice())
      return Comlink.transfer(result, [result.data.buffer])
    } catch (error) {
      keep(undefined)
      throw error
    }
  }

  private async assemblePreviewDem(
    request: PreviewDemRequest,
    grid: SampleGrid,
    check: () => void,
    onProgress?: (p: PreviewDemProgress) => void,
    onInterim?: (r: PreviewDemResult) => void,
  ): Promise<PreviewDemResult> {
    if (request.water) void prefetchWater(this.ctx, [grid], resolveWaterTiles(this.ctx, request.water.source, request.water.detail, request.keys, check))
    const source = getSource(request.sourceId)
    // Zoom ceilings of the area (regional zooms, ADR 0018 §4), then one level lower while land tiles are missing at
    // the zoom the preview fetches. For the texts and the estimate of the Download tab; a DL finds its own
    const output = createSampleGrid({ ...request.grid, previewResolution: Number.POSITIVE_INFINITY })
    const zoomsOf = (cap: number) => {
      const download = outputZoom(output, cap, source, request.upsampling)
      return { download, preview: previewZoom(grid, download, source) }
    }
    // The regional files are asked first, which takes up to a second. When the zoom to fetch is the same whatever they
    // offer, its tiles come meanwhile
    const least = zoomsOf(source.maxZoom).preview
    const prefetch = (zooms: typeof least) => {
      void prefetchDem(this.ctx, source, planTiles(grid, zooms.fetched, source.tileSize, demPlanMargin(source, zooms), request.interpolation).tiles)
    }
    if (source.regional && least.fetched <= source.maxZoom && zoomsOf(Number.POSITIVE_INFINITY).preview.fetched === least.fetched) {
      prefetch(least)
    }
    const caps = await zoomCaps(this.ctx, source, request.grid, !!request.cs2, check)
    const planned = zoomsOf(caps.world).preview
    const wanted = planned.fetched
    // settleZoom asks for the tiles of the grid alone: those of the margin around it come at the same time
    if (wanted > source.maxZoom) prefetch(planned)
    const settled = await settleZoom(this.ctx, source, grid, wanted, check, null, share => onProgress?.({ phase: 'preparing', share }))
    // The ceiling at which this zoom is the one to fetch
    if (settled < wanted) caps.world = settled - request.upsampling.fetchZoomOffset
    const { download: downloadZoom, preview: zooms } = zoomsOf(caps.world)
    const result = await assembleDem(this.ctx, grid, request.sourceId, request.keys, zooms, check, {
      onProgress: onProgress && (p => onProgress({ ...p, downloadZoom })),
      onInterim: onInterim && (r => onInterim(Comlink.transfer({ ...r, downloadZoom }, [r.data.buffer]))),
      gbs: request.upsampling,
      interpolation: request.interpolation,
    })
    return { ...result, zoomCaps: caps, downloadZoom }
  }

  /**
   * Water type mask and distance fields on the sample grid (ADR 0005 §17 steps 1-4).
   * Call right after buildPreviewDem; it does not cancel the running build, and buildPreviewDem / cancel cancel it.
   */
  public async buildWater(request: WaterRequest, onTiles?: (c: TileCount) => void): Promise<WaterResult> {
    const part = openLevel(this.ctx.parts)
    try {
      const result = await this.assembleWaterWithLevel(request, part, onTiles)
      return Comlink.transfer(result, waterBuffers(result))
    } finally {
      part.end()
    }
  }

  private async assembleWaterWithLevel(request: WaterRequest, part: PreviewPart<WaterLevelWorkerApi>, onTiles?: (c: TileCount) => void): Promise<WaterResult> {
    const check = this.canceller()
    const grid = createSampleGrid(request.grid)
    const { source, detail, keys } = request
    const result = await assembleWater(this.ctx, grid, { source: getWaterSource(source), detail }, resolveWaterTiles(this.ctx, source, detail, keys, check), request.lineClasses, check, onTiles)
    // The surface needs the preview DEM of the same Preview: the viewer shows the water with that terrain anyway
    const copy = this.demCopy?.generation === this.generation ? this.demCopy : undefined
    const heights = await copy?.heights
    check()
    if (this.demCopy === copy) this.demCopy = undefined
    if (heights?.length === result.mask.length) {
      const t0 = performance.now()
      const { mask, sdf, toOcean, toFresh, thinDist, thinHalf, lines } = result
      const { level, input } = await buildLevelIn(part, { mask, heights, fields: { sdf, toOcean, toFresh }, thin: { thinDist, thinHalf }, lines, options: request.level, seaLevel: findSeaLevel(mask, heights) }, grid)
      check()
      Object.assign(result, { level, mask: input.mask, lines: input.lines, ...input.fields, ...input.thin })
      result.stats.ms.level = performance.now() - t0
    }
    return result
  }

  /**
   * Seabed of the grid range from Mapzen or MapTiler Ocean (max zoom 7), B-spline upsampled to the sample grid and limited
   * to ≤ 0 m (ADR 0006 §1 / §2). Call right after buildPreviewDem; it does not cancel the running build.
   * Missing tiles are filled from the surroundings (no delayed refetch; test).
   */
  public async buildBathymetry(request: BathymetryRequest, onTiles?: (c: TileCount) => void): Promise<BathymetryResult> {
    const result = await assembleBathymetry(this.ctx, createSampleGrid(request.grid), request.source, request.keys, this.canceller(), false, onTiles)
    return Comlink.transfer(result, [result.data.buffer])
  }

  /**
   * Land cover of the grid range from ESA WorldCover (realistic colors only). Call right after buildPreviewDem; it does
   * not cancel the running build
   */
  public async buildLandCover(request: LandCoverRequest): Promise<LandCoverResult> {
    // The heights of the same Preview tell bare mountains from desert; taken now, before buildWater lets them go
    const copy = this.demCopy?.generation === this.generation ? this.demCopy : undefined
    const part = this.ctx.parts.open()
    try {
      const result = await assembleLandCover(this.ctx, createSampleGrid(request.grid), part, this.canceller(), copy?.heights)
      return Comlink.transfer(result, [result.data.buffer, result.wet.buffer])
    } finally {
      part.end()
    }
  }

  /**
   * Seabed detail field of a map range (ADR 0006 §2): built once on its own grid and shared by the preview and the
   * DL chunks, which upsample it. Call after buildBathymetry (the tiles are then mostly in the cache)
   */
  public async buildSeabedDetail(request: SeabedDetailRequest): Promise<SeabedDetailResult> {
    const t0 = performance.now()
    const r = await seabedDetailOf(this.ctx, request.area, request.source, request.keys, this.canceller(), request.need)
    const result = { ...r, ms: performance.now() - t0 }
    return Comlink.transfer(result, [result.fields.gullies, result.fields.noise].filter(f => !!f).map(f => f.buffer))
  }

  /** DL (ADR 0009 / 0013, core/dl/download.ts). Cancelled by cancel() or a new buildPreviewDem */
  public download(job: DownloadJob, onProgress?: (p: DownloadProgress) => void): Promise<DownloadResult> {
    return runDownload(this.ctx, this.chunks, this.archiveCache, job, this.canceller(), onProgress)
  }

  public limitArchiveCache(bytes: number): Promise<void> {
    return this.archiveCache.setLimit(bytes)
  }

  public dispose() {
    this.cancel()
    this.ctx.dispose()
  }
}

Comlink.expose(new FetchCoordinatorWorker())
