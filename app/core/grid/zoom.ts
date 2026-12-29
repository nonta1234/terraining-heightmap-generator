/**
 * Terrain zooms (ADR 0029): the one rule the preview, the DL, the tile estimate and the texts share.
 * - target: the zoom the grid needs, whatever the source has
 * - fetched: the target, or the source's max zoom when that is lower, then lowered by the Fetch zoom setting
 * - reached: where Upsampling (GBS) ends. Below the target the resampling interpolates the rest; above it the detail is
 *   shrunk back (oversampled), at most OVERSAMPLING_ZOOMS over it: more costs 4 times the pixels per zoom for nothing
 */
import { requiredZoom } from './sampleGrid'
import type { SampleGrid, TerrainZoom, Upsampling } from '~/types/grid'
import type { RasterDemSource } from '~/types/sources'

const OVERSAMPLING_ZOOMS = 1

type ZoomSettings = Pick<Upsampling, 'fetchZoomOffset' | 'steps'>

/** Zooms of an output. maxZoom: the zoom ceiling of its area (ZoomCaps) */
export const outputZoom = (grid: SampleGrid, maxZoom: number, source: Pick<RasterDemSource, 'minZoom'>, { fetchZoomOffset, steps }: ZoomSettings): TerrainZoom => {
  const target = requiredZoom(grid, Number.POSITIVE_INFINITY, source.minZoom)
  const fetched = Math.max(Math.min(target, maxZoom) + fetchZoomOffset, source.minZoom)
  return { target, fetched, reached: Math.min(fetched + steps, target + OVERSAMPLING_ZOOMS) }
}

/**
 * Zooms of a preview: those of its DL, but no higher than the preview's own resolution needs. The GBS levels depend on
 * the world position alone, so the preview shows a level the DL passes through (ADR 0011)
 */
export const previewZoom = (grid: SampleGrid, download: TerrainZoom, source: Pick<RasterDemSource, 'minZoom'>): TerrainZoom => {
  const target = requiredZoom(grid, Number.POSITIVE_INFINITY, source.minZoom)
  return { target, fetched: Math.min(download.fetched, target), reached: Math.min(download.reached, target) }
}

/** Whether `steps` can be chosen: they do not go further over the target than allowed */
export const stepsAllowed = (z: TerrainZoom, steps: number) => z.fetched + steps <= z.target + OVERSAMPLING_ZOOMS
