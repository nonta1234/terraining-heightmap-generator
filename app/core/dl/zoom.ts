/**
 * Terrain zooms of every output of a DL (the rule: core/grid/zoom.ts), before it runs
 */
import { createSampleGrid, effectiveZoom } from '~/core/grid/sampleGrid'
import { outputZoom } from '~/core/grid/zoom'
import { waterZoom } from '~/core/grid/waterZoom'
import { getSource, getWaterSource } from '~/core/sources/definitions'
import { playableGrid } from './cs2'
import type { DownloadJob, DownloadZoom } from '~/types/dl'
import type { ZoomCaps } from '~/types/fetch'
import type { SampleGrid, Upsampling } from '~/types/grid'

/**
 * Zooms of a DL's outputs, in the order they are made. Expected ones: settleZoom may lower them when the DL runs
 * (above the source's maxZoom only), which its progress reports
 */
export const downloadZooms = (job: Pick<DownloadJob, 'grid' | 'sourceId' | 'cs2'> & { zoomCaps?: ZoomCaps, upsampling: Pick<Upsampling, 'fetchZoomOffset' | 'steps'> }): DownloadZoom[] => {
  const source = getSource(job.sourceId)
  // The padding does not change the zoom
  const world = createSampleGrid({ ...job.grid, previewResolution: Number.POSITIVE_INFINITY, paddingMeters: 0 })
  const of = (output: string, grid: SampleGrid, cap: number | undefined): DownloadZoom =>
    ({ output, effective: effectiveZoom(grid), ...outputZoom(grid, cap ?? source.maxZoom, source, job.upsampling) })
  return job.cs2
    ? [of('playable map', playableGrid(world, 0), job.zoomCaps?.playable), of('world map', world, job.zoomCaps?.world)]
    : [of('heightmap', world, job.zoomCaps?.world)]
}

/** Zooms of the water tiles of a DL's outputs (CS2: the playable map's too) */
export const downloadWaterZooms = (job: Pick<DownloadJob, 'grid' | 'waterSource' | 'waterDetail' | 'cs2'>): { world: number, playable?: number } => {
  const world = createSampleGrid({ ...job.grid, previewResolution: Number.POSITIVE_INFINITY, paddingMeters: 0 })
  const of = (grid: SampleGrid) => waterZoom(grid, getWaterSource(job.waterSource), job.waterDetail)
  return { world: of(world), ...(job.cs2 ? { playable: of(playableGrid(world, 0)) } : {}) }
}
