import * as Comlink from 'comlink'
import ErosionWorker from '~/core/workers/erosionWorker.ts?worker'
import type { ErosionGrid, ErosionParams } from '~/core/effects/erosion'
import type { ErosionWorkerType } from '~/core/workers/erosionWorker'

let remote: Comlink.Remote<ErosionWorkerType> | undefined

/** The erosion worker (ADR 0021), created on first use */
const getWorker = () => {
  remote ??= Comlink.wrap<ErosionWorkerType>(new ErosionWorker())
  return remote
}

/** Run the erosion; the inputs are copied (not transferred) so the caller keeps them */
export const erode = (
  input: Float32Array,
  reference: Float32Array,
  grid: ErosionGrid,
  params: ErosionParams,
  mask: Uint8Array | null,
  onProgress?: (phase: 'hydraulic' | 'thermal', done: number, total: number) => void,
) => getWorker().erode(input, reference, grid, params, mask, onProgress ? Comlink.proxy(onProgress) : undefined)

export const cancelErosion = () => getWorker().cancel()
