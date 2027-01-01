/**
 * Zoom of the water vector tiles of a grid (ADR 0005 §23, ADR 0023). Lower tiles leave out small water, merge narrow
 * channels (land between them turns into water) and simplify the shorelines. Water detail sets how far above the needed
 * precision to go, within a number of tiles
 */
import { requiredZoom, WORLD_TILE_SIZE } from './sampleGrid'
import type { SampleGrid } from '~/types/grid'
import type { WaterDetail } from '~/types/sources'

/** A vector tile holds 4096 positions a side where a raster tile has 512 pixels: as fine as 3 zooms further in */
const VECTOR_TILE_ZOOMS = Math.log2(4096 / WORLD_TILE_SIZE)
/** Zooms above what the positions need. Low: the rule before Water detail (user decision 2026-12-15); High: as far as the tiles allow */
const DETAIL_OFFSET: Record<WaterDetail, number> = { low: 2, mid: 3, high: Number.POSITIVE_INFINITY }
/** Tiles of one output that Mid and High may come to, about (user decision 2027-01-01; OpenFreeMap is run by one person) */
const MAX_TILES = 250

/**
 * Tiles that the whole output covers at a zoom: the mean over where the tile borders fall, without the padding. From
 * the fields a DL chunk shares with its output, so that every chunk takes the same zoom
 */
const tilesAt = (grid: SampleGrid, zoom: number) => {
  const perKm = 1000 * grid.worldPxPerMeter * 2 ** zoom / WORLD_TILE_SIZE
  const w = grid.sizeKm * perKm
  const h = grid.heightKm * perKm
  const theta = grid.angle * Math.PI / 180
  return w * h + (w + h) * (Math.abs(Math.cos(theta)) + Math.abs(Math.sin(theta))) + 1
}

export const waterZoom = (grid: SampleGrid, source: { minZoom: number, maxZoom: number }, detail: WaterDetail) => {
  const needed = requiredZoom(grid, Number.POSITIVE_INFINITY) - VECTOR_TILE_ZOOMS
  const within = (zoom: number) => Math.min(Math.max(zoom, source.minZoom), source.maxZoom)
  const low = within(needed + DETAIL_OFFSET.low)
  let zoom = within(needed + DETAIL_OFFSET[detail])
  while (zoom > low && tilesAt(grid, zoom) > MAX_TILES) zoom--
  return zoom
}
