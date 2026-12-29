/**
 * Terraces of rounded heights (ADR 0030). A source may round its heights to a step that depends on the zoom
 * (RasterDemSource.heightStep; Mapterhorn: 0.5 m at z12). On level ground the steps show as terraces along the contour
 * lines, and Upsampling keeps them. wasm/pipeline_lib/src/unstep.rs (upsampleToGridWasm in resampleWasm.ts) takes them out
 * before anything else is done to the fetched mosaic:
 * - Only where the heights of 5 × 5 px differ by one step at most: elsewhere the fine relief is real and stays.
 * - There each height moves by half a step at most, so it still rounds to the source's value. Within that it goes to the
 *   smoothest surface (biharmonic relaxation, from 4 px cells down to single pixels).
 * - A neighbour more than 1.5 steps away is not the same ground: lakes stay level up to a steep bank.
 * Few relaxations on few levels: a pixel depends on what is near it alone, so chunks and blocks meet without a seam
 */
import { GBS_PLAN_MARGIN_PX } from './gbs'
import type { RasterDemSource } from '~/types/sources'
import type { TerrainZoom } from '~/types/grid'

/** Pixels beyond the ones used that the smoothing needs: farther ones change a height by less than 1 mm (measured) */
export const STEP_MARGIN_PX = 24
/** The coarsest cells of the smoothing (px): its input starts at a multiple of them, or the blocks would differ */
export const STEP_CELL_PX = 4

/** Source pixels to plan around the ones the resampling reads: for the smoothing of the steps and for Upsampling */
export const demPlanMargin = (source: RasterDemSource, zooms: Pick<TerrainZoom, 'fetched' | 'reached'>): number =>
  (source.heightStep ? STEP_MARGIN_PX : 0) + (zooms.fetched < zooms.reached ? GBS_PLAN_MARGIN_PX : 0)
