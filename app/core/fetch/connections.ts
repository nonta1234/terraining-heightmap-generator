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

/** The scheduler's ceiling for the keyed services */
const KEYED_MAX = 16

export const CONNECTIONS: Record<ConnectionId, ConnectionLimit> = {
  'maptiler': { initial: 8, max: KEYED_MAX },
  'mapbox': { initial: 8, max: KEYED_MAX },
  // A community-run service without a published rate limit (2026-12-12): starts below the keyed services and stays at
  // 8 or fewer (user decision 2026-12-12)
  'mapterhorn': { initial: 6, max: 8 },
  'mapterhorn-region': { initial: 2, max: 2 },
  // Byte ranges of up to 4 MB for a DL (measured at 6, 2026-12-15). The tile lane above rests meanwhile, so Mapterhorn
  // stays at 8 or fewer but for an archive given up in the middle of a DL
  'mapterhorn-archive': { initial: 6, max: 6 },
  'maptiler-ocean': { initial: 8, max: KEYED_MAX },
  // Hosted by AWS (no published rate limit); same initial value as the other sources
  'mapzen-ocean': { initial: 8, max: KEYED_MAX },
  // Run by one person on donations (ADR 0023). Its terms allow at most 4 parallel requests: the water tiles and their
  // TileJSON (scheduler) and the map images (mapImage/ofmRenderer.ts) share the same 4 over all threads and tabs
  'openfreemap': { initial: 4, max: 4, shared: 4 },
  'maptiler-vector': { initial: 8, max: KEYED_MAX },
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
