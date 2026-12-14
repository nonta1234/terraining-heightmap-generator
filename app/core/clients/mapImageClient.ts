import * as Comlink from 'comlink'
import { residentWorker } from '~/core/clients/residentWorker'
import MapImageWorker from '~/core/workers/mapImageWorker.ts?worker'
import type { MapImageJob, MapImageProgress, MapImageResult, MapImageWorkerType, TileState } from '~/core/workers/mapImageWorker'
import type { TileRequest } from '~/core/mapImage/plan'

/** The map image worker (ADR 0016), created on first use and kept */
const onWorker = residentWorker<MapImageWorkerType>(() => new MapImageWorker(), 'Map image worker')

/**
 * Rejects with a CancelledError after cancelMapImage. `render`: the sections drawn on this thread (OpenFreeMap), each
 * handed to the worker (transferred)
 */
export const makeMapImage = (
  job: MapImageJob,
  onProgress?: (p: MapImageProgress) => void,
  render?: (t: TileRequest) => Promise<ImageBitmap>,
): Promise<MapImageResult> =>
  onWorker(w => w.make(
    job,
    onProgress ? Comlink.proxy(onProgress) : undefined,
    render
      ? Comlink.proxy(async (t: TileRequest) => {
          const image = await render(t)
          return Comlink.transfer(image, [image])
        })
      : undefined,
  ))

/** A worker that failed has nothing to cancel */
export const cancelMapImage = () => onWorker(w => w.cancel()).catch(() => undefined)

export type { MapImageJob, MapImageProgress, MapImageResult, TileState }
