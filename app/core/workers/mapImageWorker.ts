// Map image (ADR 0016): fetches the static images or the XYZ tiles (requests at a time from fetch/connections.ts,
// retried on network errors, 429 and 5xx), draws each on one canvas as it arrives, adds the logo and the attribution and encodes the PNG.
// Composition and encoding are Ver2's (getCustomMapImageWorker); images fetched north up are drawn turned (plan.ts).
// OpenFreeMap: the sections are drawn by MapLibre on the main thread (ofmRenderer.ts) and handed over one by one
// through `render`; this worker lays them out and encodes as for the static images
// The key goes only into the request URLs: error messages carry the status, never the URL

// First: canvg needs `global` when it loads
import './globalShim'
import * as Comlink from 'comlink'
import { Canvg } from 'canvg'
import { DOMParser } from '@xmldom/xmldom'
import logoUrl from '~/assets/svg/mapboxgl-ctrl-logo.svg'
import initPng, { encode_png } from '~~/wasm/png_lib/pkg'
import { bearingOf, TILE_REQUEST, tileLayout, type MapImageArea, type MapImagePlan, type TileRequest } from '~/core/mapImage/plan'
import type { MapImageSource } from '~/core/mapImage/styles'
import { CancelledError, sleep, withTimeout } from '~/core/fetch/scheduler'
import { CONNECTIONS } from '~/core/fetch/connections'

export interface MapImageJob {
  source: MapImageSource
  /** Style path / map ID */
  style: string
  key: string
  area: MapImageArea
  plan: MapImagePlan
  attribution: string
  /** XYZ tiles: JPEG for imagery (smaller), PNG for the drawn maps */
  imagery: boolean
  /** Logo drawn at the bottom left: Mapbox always; MapTiler on the free plan (its terms) */
  logo?: 'mapbox' | 'maptiler'
}

/** skipped: a corner of the north-up grid outside the rotated area, not fetched */
export type TileState = 'waiting' | 'fetching' | 'retrying' | 'done' | 'retried' | 'skipped'

export interface MapImageProgress {
  phase: 'fetching' | 'encoding'
  tiles: TileState[]
  cols: number
}

export interface MapImageResult {
  blob: Blob
  size: number
  ms: number
  retries: number
}

const RETRY_DELAYS_MS = [1000, 2000, 4000]
/** One tile request, body included: a stalled one is given up and retried like a network error (user decision 2026-12-11) */
const TILE_TIMEOUT_MS = 30_000
/** Longest Retry-After waited for (a longer one is cut to it; a date form is not read) */
const RETRY_AFTER_MAX_MS = 60_000
const SOURCE_NAME: Record<MapImageSource, string> = { openfreemap: 'OpenFreeMap', mapbox: 'Mapbox', maptiler: 'MapTiler' }

class HttpError extends Error {
  /** Retry-After of a 429 (ms), when the server says */
  readonly retryAfterMs?: number
  constructor(readonly status: number, source: MapImageSource, retryAfter?: string | null) {
    super(`${SOURCE_NAME[source]} returned HTTP ${status}`)
    this.name = 'HttpError'
    const s = Number(retryAfter)
    if (retryAfter && Number.isFinite(s) && s > 0) this.retryAfterMs = Math.min(s * 1000, RETRY_AFTER_MAX_MS)
  }
}


const coord = (v: number) => v.toFixed(7)

const urlOf = (job: MapImageJob, t: TileRequest) => {
  const size = `${TILE_REQUEST}x${TILE_REQUEST}@2x`
  const key = encodeURIComponent(job.key)
  if (t.tile) return `https://api.maptiler.com/maps/${job.style}/256/${t.tile.z}/${t.tile.x}/${t.tile.y}@2x.${job.imagery ? 'jpg' : 'png'}?key=${key}`
  // Local: north up, turned when drawn (MapTiler has no bearing)
  const bearing = job.plan.method === 'bearing' ? bearingOf(job.area.angle) : 0
  return job.source === 'mapbox'
    ? `https://api.mapbox.com/styles/v1/${job.style}/static/${coord(t.lng)},${coord(t.lat)},${job.plan.zoom},${bearing}/${size}?access_token=${key}&attribution=false&logo=false`
    : `https://api.maptiler.com/maps/${job.style}/static/${coord(t.lng)},${coord(t.lat)},${job.plan.zoom}/${size}.png?key=${key}&attribution=false`
}

const retryable = (e: unknown) => e instanceof HttpError ? e.status === 429 || e.status >= 500 : (e as Error).name !== 'AbortError'


let controller: AbortController | undefined

// MapTiler's logo as its SDK shows it (no key needed)
const MAPTILER_LOGO_URL = 'https://api.maptiler.com/resources/logo.svg'
/** @2x of the logos (Mapbox 90 × 21, MapTiler 67 × 20), as the text is @2x */
const LOGO = {
  mapbox: { url: logoUrl, w: 180, h: 42 },
  maptiler: { url: MAPTILER_LOGO_URL, w: 134, h: 40 },
} as const

const drawLogo = async (ctx: OffscreenCanvasRenderingContext2D, kind: keyof typeof LOGO, s: number, signal: AbortSignal) => {
  const spec = LOGO[kind]
  const w = Math.round(spec.w * s)
  const h = Math.round(spec.h * s)
  const logo = new OffscreenCanvas(w, h)
  const logoCtx = logo.getContext('2d') as OffscreenCanvasRenderingContext2D
  // A cancel aborts it as the tiles (by CancelledError, which the caller tells from a failure)
  const res = await fetch(spec.url, { signal }).catch((e: unknown) => {
    throw signal.aborted ? new CancelledError() : e
  })
  if (!res.ok) throw new Error(`The ${kind === 'mapbox' ? 'Mapbox' : 'MapTiler'} logo could not be loaded (HTTP ${res.status})`)
  const svg = await res.text()
  const v = Canvg.fromString(logoCtx, svg, { DOMParser, ignoreDimensions: true })
  v.resize(w, h)
  await v.render()
  ctx.drawImage(logo, Math.round(8 * s), ctx.canvas.height - h - Math.round(8 * s))
}

const drawAttribution = (ctx: OffscreenCanvasRenderingContext2D, text: string, s: number) => {
  const { width, height } = ctx.canvas
  ctx.font = `${Math.round(20 * s)}px "Helvetica Neue", Arial, Helvetica, sans-serif`
  const pad = Math.round(5 * s)
  const boxW = ctx.measureText(text).width + pad * 2
  const boxH = Math.round(30 * s)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)'
  ctx.fillRect(width - boxW, height - boxH, boxW, boxH)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'bottom'
  ctx.fillText(text, width - pad, height - Math.round(2 * s))
}

const api = {
  /**
   * `render`: the image of a section, made elsewhere (OpenFreeMap; one at a time, its requests retried there). Absent:
   * fetched here from the static APIs or the tiles
   */
  async make(job: MapImageJob, onProgress?: (p: MapImageProgress) => void, render?: (t: TileRequest) => Promise<ImageBitmap>): Promise<MapImageResult> {
    controller?.abort()
    const ctl = new AbortController()
    controller = ctl
    const { signal } = ctl
    const t0 = performance.now()
    const { plan } = job
    const { cols, rows, drawSide, tiles, transform } = tileLayout(job.area, plan)
    const states: TileState[] = Array.from({ length: cols * rows }, () => 'skipped')
    for (const t of tiles) states[t.index] = 'waiting'
    const report = (phase: MapImageProgress['phase']) => onProgress?.({ phase, tiles: [...states], cols })
    let retries = 0

    const canvas = new OffscreenCanvas(plan.size, plan.size)
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D
    ctx.imageSmoothingQuality = 'high'
    // Tile offsets from the center (native px) to the image: scaled, and turned unless the bearing did it
    ctx.setTransform(...transform, plan.size / 2, plan.size / 2)

    const renderTile = async (t: TileRequest) => {
      states[t.index] = 'fetching'
      report('fetching')
      const image = await render!(t)
      if (signal.aborted) {
        image.close()
        throw new CancelledError()
      }
      ctx.drawImage(image, t.x, t.y, drawSide, drawSide)
      image.close()
      states[t.index] = 'done'
      report('fetching')
    }

    const fetchTile = async (t: TileRequest) => {
      for (let attempt = 0; ; attempt++) {
        states[t.index] = attempt ? 'retrying' : 'fetching'
        report('fetching')
        const request = withTimeout(signal, TILE_TIMEOUT_MS)
        try {
          let blob: Blob
          try {
            const res = await fetch(urlOf(job, t), { signal: request.signal })
            if (!res.ok) throw new HttpError(res.status, job.source, res.headers.get('Retry-After'))
            blob = await res.blob()
          } catch (e) {
            // The timeout aborts the request too: retried as a network error (only a cancel is not retried)
            if (request.timedOut() && !signal.aborted) throw new Error(`${SOURCE_NAME[job.source]} did not answer in ${TILE_TIMEOUT_MS / 1000} s`, { cause: e })
            throw e
          } finally {
            request.dispose()
          }
          const image = await createImageBitmap(blob)
          ctx.drawImage(image, t.x, t.y, drawSide, drawSide)
          image.close()
          states[t.index] = attempt ? 'retried' : 'done'
          report('fetching')
          return
        } catch (e) {
          if (signal.aborted) throw new CancelledError()
          if (attempt >= RETRY_DELAYS_MS.length || !retryable(e)) throw e
          retries++
          states[t.index] = 'retrying'
          report('fetching')
          // A 429 waits as long as the server asks (as the tile scheduler does), else the delay of the attempt
          await sleep(Math.max(RETRY_DELAYS_MS[attempt]!, e instanceof HttpError ? e.retryAfterMs ?? 0 : 0), signal)
        }
      }
    }

    try {
      report('fetching')
      let next = 0
      const run = async () => {
        while (next < tiles.length && !signal.aborted) await (render ? renderTile : fetchTile)(tiles[next++]!)
      }
      // The first failure stops the others
      const concurrency = render ? 1 : CONNECTIONS[job.source === 'mapbox' ? 'mapbox-map-image' : 'maptiler-map-image'].max
      await Promise.all(Array.from({ length: Math.min(concurrency, tiles.length) }, run)).catch((e) => {
        ctl.abort()
        throw e
      })
      if (signal.aborted) throw new CancelledError()

      report('encoding')
      ctx.resetTransform()
      // Small images get a smaller logo and text
      const s = Math.min(1, Math.max(0.5, plan.size / 2000))
      if (job.logo) await drawLogo(ctx, job.logo, s, signal)
      drawAttribution(ctx, job.attribution, s)

      const pixels = ctx.getImageData(0, 0, plan.size, plan.size)
      await initPng()
      const png = encode_png(
        new Uint8Array(pixels.data.buffer),
        plan.size,
        plan.size,
        'Rgba',
        'Eight',
        plan.size > 4096 ? 'Best' : 'Default',
      )
      if (signal.aborted) throw new CancelledError()
      return { blob: new Blob([png as BlobPart], { type: 'image/png' }), size: plan.size, ms: performance.now() - t0, retries }
    } finally {
      // Free the canvas memory now (16384² is 1 GiB)
      canvas.width = 0
      canvas.height = 0
      if (controller === ctl) controller = undefined
    }
  },

  cancel() {
    controller?.abort()
  },
}

export type MapImageWorkerType = typeof api

Comlink.expose(api)
