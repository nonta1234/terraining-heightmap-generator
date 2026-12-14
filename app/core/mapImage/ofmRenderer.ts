/**
 * OpenFreeMap map images (ADR 0023 ⑦): one hidden MapLibre map draws the sections of the static-image grid (plan.ts
 * `bearing`: 1005 × 1005 css px at pixel ratio 2, turned by the bearing, labels level) one after another; the map image
 * worker lays them out as it does the static images. The spike found 2 × 2 sections identical to one image (0 px,
 * experiments/20261213-openfreemap.md). It runs on the main thread (MapLibre needs the DOM and WebGL) and is loaded
 * only when used.
 * Every OpenFreeMap request goes through addProtocol to this module's limiter (the `openfreemap` connection's
 * requests at a time, each holding one of its slots shared with the water tiles and the other tabs; retried on network
 * errors, 429 and 5xx, a timeout each): MapLibre's own fetching is never left to itself. A request that still fails ends the map image: a missing tile would leave a hole
 */
import type { Map as MapLibreMap, RequestParameters } from 'maplibre-gl'
import { CancelledError, sleep, withTimeout } from '~/core/fetch/scheduler'
import { acquireSlot, CONNECTIONS } from '~/core/fetch/connections'

const ORIGIN = 'https://tiles.openfreemap.org/'
const PROTOCOL = 'terraining-ofm'
/** A map image also does not start while a DL takes OpenFreeMap water (useMapImageSession) */
const CONCURRENCY = CONNECTIONS.openfreemap.max
const RETRY_DELAYS_MS = [1000, 2000, 4000]
const REQUEST_TIMEOUT_MS = 15_000
const RETRY_AFTER_MAX_MS = 60_000
/** CSS px of a section: TILE_REQUEST of plan.ts, drawn at pixel ratio 2 */
const PIXEL_RATIO = 2

export const ofmStyleUrl = (id: string) => `${ORIGIN}styles/${id}`

class HttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs?: number) {
    super(`OpenFreeMap returned HTTP ${status}`)
    this.name = 'HttpError'
  }
}

/** At most `n` tasks at a time, in the order they ask */
const limiter = (n: number) => {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>(resolve => queue.push(resolve))
    active++
    try {
      return await task()
    } finally {
      active--
      queue.shift()?.()
    }
  }
}

export interface OfmRenderer {
  /** One section centered on (lng, lat): an ImageBitmap of side × side device px */
  render(lng: number, lat: number, zoom: number, bearing: number): Promise<ImageBitmap>
  /** Network requests so far (attempts included) */
  requests(): number
  retries(): number
  dispose(): void
}

/** `side`: the section side in css px. Cancelled by `signal` (the pending section rejects with a CancelledError) */
export const createOfmRenderer = async (styleId: string, side: number, signal: AbortSignal): Promise<OfmRenderer> => {
  const [maplibregl, worker] = await Promise.all([
    import('maplibre-gl'),
    // MapLibre finds its worker next to its own module, which Vite's bundling moves: give it one Vite bundles
    import('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'),
  ])
  maplibregl.setWorkerUrl(worker.default)
  const limit = limiter(CONCURRENCY)
  let requests = 0
  let retries = 0
  /** The first request that failed for good: the section ends with it */
  let failure: Error | undefined

  const load = async (params: RequestParameters, abort: AbortController) => {
    const url = `${ORIGIN}${params.url.slice(PROTOCOL.length + 3)}`
    // A cancel of the map image drops MapLibre's request too (AbortSignal.any is not on older Safari)
    const onCancel = () => abort.abort()
    signal.addEventListener('abort', onCancel, { once: true })
    try {
      return await attempts(url, params, abort)
    } finally {
      signal.removeEventListener('abort', onCancel)
    }
  }
  const attempts = async (url: string, params: RequestParameters, abort: AbortController) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await limit(async () => {
          if (abort.signal.aborted) throw new CancelledError()
          // Waiting for a shared slot is not part of the timeout
          const release = await acquireSlot('openfreemap', abort.signal)
          requests++
          const request = withTimeout(abort.signal, REQUEST_TIMEOUT_MS)
          try {
            // No headers of our own: OpenFreeMap answers no preflight (405)
            const r = await fetch(url, { signal: request.signal })
            if (!r.ok) {
              const s = Number(r.headers.get('Retry-After'))
              throw new HttpError(r.status, Number.isFinite(s) && s > 0 ? Math.min(s * 1000, RETRY_AFTER_MAX_MS) : undefined)
            }
            const data = params.type === 'json' ? await r.json() as object : params.type === 'string' ? await r.text() : await r.arrayBuffer()
            return { data, cacheControl: r.headers.get('Cache-Control'), expires: r.headers.get('Expires') }
          } catch (e) {
            if (request.timedOut() && !abort.signal.aborted) throw new Error(`OpenFreeMap did not answer in ${REQUEST_TIMEOUT_MS / 1000} s`, { cause: e })
            throw e
          } finally {
            request.dispose()
            release()
          }
        })
        return res
      } catch (e) {
        // MapLibre dropped the request (a tile no longer needed) or the map image was cancelled
        if (abort.signal.aborted) throw e
        const retryable = e instanceof HttpError ? e.status === 429 || e.status >= 500 : true
        if (attempt >= RETRY_DELAYS_MS.length || !retryable) {
          failure ??= e as Error
          throw e
        }
        retries++
        await sleep(Math.max(RETRY_DELAYS_MS[attempt]!, e instanceof HttpError ? e.retryAfterMs ?? 0 : 0), abort.signal)
      }
    }
  }
  maplibregl.addProtocol(PROTOCOL, load)

  const container = document.createElement('div')
  container.setAttribute('aria-hidden', 'true')
  Object.assign(container.style, { position: 'fixed', left: '-100000px', top: '0', width: `${side}px`, height: `${side}px`, pointerEvents: 'none' })
  document.body.appendChild(container)
  let map: MapLibreMap | undefined

  const dispose = () => {
    map?.remove()
    map = undefined
    container.remove()
    maplibregl.removeProtocol(PROTOCOL)
  }

  /** The next idle of the map, or the first failed request, or the cancel */
  const settled = (m: MapLibreMap) => new Promise<void>((resolve, reject) => {
    const done = () => {
      m.off('idle', onIdle)
      m.off('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const onIdle = () => {
      done()
      if (failure) reject(failure)
      else resolve()
    }
    const onError = () => {
      if (!failure) return // MapLibre's own warnings (e.g. a style filter): not a missing tile
      done()
      reject(failure)
    }
    const onAbort = () => {
      done()
      reject(new CancelledError())
    }
    m.on('idle', onIdle)
    m.on('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })
  })

  return {
    async render(lng, lat, zoom, bearing) {
      if (signal.aborted) throw new CancelledError()
      if (!map) {
        map = new maplibregl.Map({
          container,
          style: `${PROTOCOL}://${ofmStyleUrl(styleId).slice(ORIGIN.length)}`,
          // Every URL of the style (TileJSON, tiles, glyphs, sprites) through the limiter
          transformRequest: url => url.startsWith(ORIGIN) ? { url: `${PROTOCOL}://${url.slice(ORIGIN.length)}` } : undefined,
          center: [lng, lat],
          zoom,
          bearing,
          pixelRatio: PIXEL_RATIO,
          interactive: false,
          fadeDuration: 0,
          attributionControl: false,
          canvasContextAttributes: { preserveDrawingBuffer: true },
        })
      } else {
        map.jumpTo({ center: [lng, lat], zoom, bearing })
        map.triggerRepaint()
      }
      await settled(map)
      return createImageBitmap(map.getCanvas())
    },
    requests: () => requests,
    retries: () => retries,
    dispose,
  }
}
