import * as Comlink from 'comlink'
import { residentWorker } from '~/core/clients/residentWorker'
import ErosionWorker from '~/core/workers/erosionWorker.ts?worker'
import type { ErosionGrid, ErosionParams } from '~/core/effects/erosion'
import type { ErosionWorkerType } from '~/core/workers/erosionWorker'

/** The erosion worker (ADR 0021), created on first use */
const onWorker = residentWorker<ErosionWorkerType>(() => new ErosionWorker(), 'Erosion worker')

/** Run the erosion; the inputs are copied (not transferred) so the caller keeps them */
export const erode = (
  input: Float32Array,
  reference: Float32Array,
  grid: ErosionGrid,
  params: ErosionParams,
  mask: Uint8Array | null,
  onProgress?: (phase: 'hydraulic' | 'thermal', done: number, total: number) => void,
) => onWorker(w => w.erode(input, reference, grid, params, mask, onProgress ? Comlink.proxy(onProgress) : undefined))

/** A worker that failed has nothing to cancel */
export const cancelErosion = () => onWorker(w => w.cancel()).catch(() => undefined)
