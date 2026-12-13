import * as Comlink from 'comlink'
import MapImageWorker from '~/core/workers/mapImageWorker.ts?worker'
import type { MapImageJob, MapImageProgress, MapImageResult, MapImageWorkerType, TileState } from '~/core/workers/mapImageWorker'
import type { TileRequest } from '~/core/mapImage/plan'

let remote: Comlink.Remote<MapImageWorkerType> | undefined

/** The map image worker (ADR 0016), created on first use and kept */
const getWorker = () => {
  remote ??= Comlink.wrap<MapImageWorkerType>(new MapImageWorker())
  return remote
}

/**
 * Rejects with a CancelledError after cancelMapImage. `render`: the sections drawn on this thread (OpenFreeMap), each
 * handed to the worker (transferred)
 */
export const makeMapImage = (
  job: MapImageJob,
  onProgress?: (p: MapImageProgress) => void,
  render?: (t: TileRequest) => Promise<ImageBitmap>,
): Promise<MapImageResult> =>
  getWorker().make(
    job,
    onProgress ? Comlink.proxy(onProgress) : undefined,
    render
      ? Comlink.proxy(async (t: TileRequest) => {
          const image = await render(t)
          return Comlink.transfer(image, [image])
        })
      : undefined,
  )

export const cancelMapImage = () => getWorker().cancel()

export type { MapImageJob, MapImageProgress, MapImageResult, TileState }
