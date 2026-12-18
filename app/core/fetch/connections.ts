/**
 * Requests at a time to each tile provider (ADR 0012 §2, ADR 0023): the one place for these numbers. The fetch
 * scheduler's lanes, the map image worker and the OpenFreeMap map image read them by connection id.
 * - initial: requests at a time when a lane starts
 * - max: the ceiling of the scheduler's AIMD increase; equal to initial, the lane stays there
 * - shared: requests at a time over every thread and tab of this origin, for a provider whose terms set a limit. Each
 *   request holds one of `shared` Web Locks (`terraining-connection/<id>/<n>`); a per-thread limit alone would let the
 *   preview, the DL, the map image and the other tabs add up. Absent: per thread only. Without the Web Locks API (very
 *   old browsers) only the per-thread limits apply
 */
import { CancelledError } from './cancelled'
import type { ConnectionLimit } from '~/types/fetch'
import type { ConnectionId } from '~/types/sources'

/** Tile services without a limit of their own on parallel requests (user decision 2026-12-15) */
const TILES: ConnectionLimit = { initial: 16, max: 32 }
/**
 * Mapterhorn: no limit of ours (user decision 2026-12-15; none is published, and Cloudflare carries it). 100 is what
 * one HTTP/2 connection carries at a time: more would only wait inside the browser, with their timeouts running
 */
const UNLIMITED: ConnectionLimit = { initial: 100, max: 100 }

export const CONNECTIONS: Record<ConnectionId, ConnectionLimit> = {
  'maptiler': TILES,
  'mapbox': TILES,
  'mapterhorn': UNLIMITED,
  'mapterhorn-region': UNLIMITED,
  // Byte ranges of up to 4 MB for a DL
  'mapterhorn-archive': UNLIMITED,
  'maptiler-ocean': TILES,
  // Hosted by AWS (no published rate limit)
  'mapzen-ocean': TILES,
  // Run by one person on donations (ADR 0023). Its terms allow at most 4 parallel requests: the water tiles and their
  // TileJSON (scheduler) and the map images (mapImage/ofmRenderer.ts) share the same 4 over all threads and tabs
  'openfreemap': { initial: 4, max: 4, shared: 4 },
  'maptiler-vector': TILES,
  // Run by VITO for ESA without a key; its terms allow any use that does not load it heavily. A handful of tiles per
  // Preview, few at a time
  'esa-worldcover': { initial: 4, max: 4 },
  // Images rendered by the services, up to 2560 px each in memory: not tiles
  'mapbox-map-image': { initial: 4, max: 4 },
  'maptiler-map-image': { initial: 4, max: 4 },
}

/** Rotates the slot a request waits for when all are taken, so waiters spread over the slots */
let nextWait = 0

/** One lock held until the returned function is called; null when `ifAvailable` and taken */
const hold = (locks: LockManager, name: string, options: LockOptions) =>
  new Promise<(() => void) | null>((resolve, reject) => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    locks.request(name, options, async (lock) => {
      if (!lock) {
        resolve(null)
        return
      }
      resolve(release)
      await held
    }).catch(reject)
  })

/**
 * Wait for one of the connection's shared slots (at once without `shared`); call the returned function when the
 * request has ended (body read or failed). Rejects with a CancelledError when `signal` aborts while waiting
 */
export const acquireSlot = async (id: ConnectionId, signal: AbortSignal): Promise<() => void> => {
  const count = CONNECTIONS[id].shared
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!count || !locks) return () => {}
  if (signal.aborted) throw new CancelledError()
  const name = (i: number) => `terraining-connection/${id}/${i}`
  for (let i = 0; i < count; i++) {
    const release = await hold(locks, name(i), { ifAvailable: true })
    if (release) return release
  }
  try {
    return (await hold(locks, name(nextWait++ % count), { signal }))!
  } catch (e) {
    if (signal.aborted) throw new CancelledError()
    throw e
  }
}
