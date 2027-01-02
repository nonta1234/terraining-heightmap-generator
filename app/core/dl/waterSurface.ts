/**
 * The sea level and the surface of the fresh water of a DL. Water far away decides them (the way down to the sea), which a
 * chunk does not see, so they are worked out once before the chunks, on one grid over the whole area (surfaceGrid.ts). The DL makes that
 * grid itself, from its output alone: nothing of a Preview goes into a DL, or its heights would change with the preview
 * resolution (user decision 2027-01-02; ADR 0013)
 */
import * as Comlink from 'comlink'
import { demPlanMargin } from '~/core/grid/heightStep'
import { outputZoom, previewZoom } from '~/core/grid/zoom'
import { getSource } from '~/core/sources/definitions'
import { assembleDem } from '~/core/fetch/dem'
import { openLevel } from '~/core/fetch/levelPart'
import { planTiles } from '~/core/fetch/plan'
import { settleZoom } from '~/core/fetch/region'
import { assembleWater } from '~/core/fetch/water'
import { levelInputBuffers, levelOnGrid } from '~/core/water/level'
import { findSeaLevel } from '~/core/water/seaLevel'
import type { ArchiveTiles } from '~/core/fetch/archiveTiles'
import type { FetchContext } from '~/core/fetch/context'
import type { DownloadJob, DownloadWater, WaterSurface } from '~/types/dl'
import type { WaterTiles } from '~/types/fetch'
import type { SampleGrid } from '~/types/grid'

export const buildWaterSurface = async (
  ctx: FetchContext,
  grid: SampleGrid,
  /** The output (CS2: the world map) and the zoom ceiling of its area */
  output: SampleGrid,
  maxZoom: number,
  job: DownloadJob,
  water: DownloadWater,
  waterTiles: WaterTiles,
  archive: ArchiveTiles | null,
  check: () => void,
  onShare?: (share: number) => void,
): Promise<WaterSurface> => {
  const source = getSource(job.sourceId)
  const zoomsUnder = (cap: number) => previewZoom(grid, outputZoom(output, cap, source, job.upsampling), source)
  // Opened at once: a worker does not start while this thread is busy
  const part = openLevel(ctx.parts)
  try {
    const wanted = zoomsUnder(maxZoom)
    const settled = await settleZoom(ctx, source, grid, wanted.fetched, check, archive)
    const zooms = settled < wanted.fetched ? zoomsUnder(settled - job.upsampling.fetchZoomOffset) : wanted
    await archive?.plan(planTiles(grid, zooms.fetched, source.tileSize, demPlanMargin(source, zooms), job.interpolation).tiles)
    onShare?.(0.1)
    const [{ data: heights }, fields] = await Promise.all([
      assembleDem(ctx, grid, job.sourceId, job.keys, zooms, check, { gbs: job.upsampling, interpolation: job.interpolation, archive }),
      assembleWater(ctx, grid, waterTiles, Promise.resolve(waterTiles), job.lineClasses, check),
    ])
    check()
    onShare?.(0.5)
    const { mask, sdf, toOcean, toFresh, thinDist, thinHalf, lines } = fields
    const seaLevel = findSeaLevel(mask, heights)
    const { thinWater, waterLines, lineWidth } = water
    const input = { mask, heights, fields: { sdf, toOcean, toFresh }, thin: { thinDist, thinHalf }, lines, options: { thinWater, waterLines, lineWidth }, seaLevel }
    const level = await part.run(w => w.plain(Comlink.transfer(input, [...levelInputBuffers(input), heights.buffer as ArrayBuffer]), grid))
    check()
    return { seaLevel, level: levelOnGrid(level, grid) }
  } finally {
    part.end()
  }
}
