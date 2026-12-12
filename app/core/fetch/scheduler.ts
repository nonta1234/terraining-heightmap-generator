import { maskUrl } from '~/core/sources/definitions'

/**
 * Fetch scheduler (ADR 0012 §2, §4, §6).
 * - Per-source concurrency: starts at the source's initial value, AIMD up to MAX_CONCURRENCY
 * - Retries transient errors with exponential backoff and jitter
 * - Identical requests in flight are shared
 * - cancel() drops the queue and aborts running requests
 */

const MAX_CONCURRENCY = 16
const MAX_ATTEMPTS = 3
const TIMEOUT_MS = 15_000
const BACKOFF_BASE_MS = 500

export type FetchOutcome =
  | { status: 'ok', bytes: ArrayBuffer }
  /** 404 / empty / other non-retryable 4xx: no data, refetching will not help */
  | { status: 'nodata', httpStatus?: number }
  /** Network error, timeout, 5xx or 429 that still failed after retries: try again later */
  | { status: 'transient', reason: string }

export class AuthError extends Error {
  constructor(public httpStatus: number) {
    super(`Request was rejected (${httpStatus}). Check the API key.`)
    this.name = 'AuthError'
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Cancelled')
    this.name = 'CancelledError'
  }
}

/** By name: an error that came through Comlink is a plain Error with the name kept */
export const isCancelled = (e: unknown) => (e as Error | undefined)?.name === 'CancelledError'

interface Job {
  url: string
  resolve: (o: FetchOutcome) => void
  tally: { bytes: number, requestMs: number } | null
  reject: (e: unknown) => void
}

class SourceLane {
  concurrency: number
  running = 0
  successStreak = 0
  pausedUntil = 0
  resumeTimer: ReturnType<typeof setTimeout> | undefined
  queue: Job[] = []

  constructor(initial: number) {
    this.concurrency = initial
  }
}

export interface SchedulerStats {
  requests: number
  retries: number
  bytes: number
  /** Sum of request durations (request start to body received), all attempts */
  requestMs: number
  concurrency: Record<string, number>
}

/** Requests of one source during a tally (DL measurement): network requests, distinct tiles, bytes, durations */
export interface SourceTally {
  requests: number
  unique: number
  bytes: number
  requestMs: number
}

export class FetchScheduler {
  private lanes = new Map<string, SourceLane>()
  private inflight = new Map<string, Promise<FetchOutcome>>()
  private controller = new AbortController()
  private cancels = 0
  private stats: SchedulerStats = { requests: 0, retries: 0, bytes: 0, requestMs: 0, concurrency: {} }
  private tally: Map<string, { requests: number, keys: Set<string>, bytes: number, requestMs: number }> | null = null

  /** Start counting requests per source (keys only, never URLs) */
  public startTally() {
    this.tally = new Map()
  }

  /** Counts since startTally, then stop counting */
  public takeTally(): Record<string, SourceTally> {
    const out: Record<string, SourceTally> = {}
    for (const [id, t] of this.tally ?? []) out[id] = { requests: t.requests, unique: t.keys.size, bytes: t.bytes, requestMs: t.requestMs }
    this.tally = null
    return out
  }

  private tallyOf(sourceId: string) {
    if (!this.tally) return null
    let t = this.tally.get(sourceId)
    if (!t) {
      t = { requests: 0, keys: new Set(), bytes: 0, requestMs: 0 }
      this.tally.set(sourceId, t)
    }
    return t
  }

  /** `key` identifies the request for de-duplication (e.g. source/z/x/y); the URL may contain an API key */
  public fetch(sourceId: string, initialConcurrency: number, key: string, url: string): Promise<FetchOutcome> {
    const shared = this.inflight.get(key)
    if (shared) return shared

    let lane = this.lanes.get(sourceId)
    if (!lane) {
      lane = new SourceLane(initialConcurrency)
      this.lanes.set(sourceId, lane)
    }
    const t = this.tallyOf(sourceId)
    if (t) {
      t.requests++
      t.keys.add(key)
    }
    const promise: Promise<FetchOutcome> = new Promise<FetchOutcome>((resolve, reject) => {
      lane.queue.push({ url, resolve, reject, tally: t })
    }).finally(() => {
      // Only this request's entry: after a cancel a new request of the key may be there
      if (this.inflight.get(key) === promise) this.inflight.delete(key)
    })
    this.inflight.set(key, promise)
    this.pump(sourceId, lane)
    return promise
  }

  /** Aborts on the next cancel() (a new controller follows each cancel) */
  public get signal(): AbortSignal {
    return this.controller.signal
  }

  /** Bumped by every cancel(): what is shared with requests (FetchContext's tile loads) is not shared across it */
  public get cancelCount() {
    return this.cancels
  }

  /**
   * Cancel every request. The shared requests are forgotten at once: their rejections settle a few microtasks later,
   * and a request of the same key made meanwhile (in the same task) must not join a cancelled one
   */
  public cancel() {
    this.cancels++
    this.inflight.clear()
    this.controller.abort()
    for (const lane of this.lanes.values()) {
      for (const job of lane.queue) job.reject(new CancelledError())
      lane.queue = []
    }
    this.controller = new AbortController()
  }

  public getStats(): SchedulerStats {
    const concurrency: Record<string, number> = {}
    for (const [id, lane] of this.lanes) concurrency[id] = lane.concurrency
    return { ...this.stats, concurrency }
  }

  private pump(sourceId: string, lane: SourceLane) {
    const now = Date.now()
    if (lane.pausedUntil > now) {
      lane.resumeTimer ??= setTimeout(() => {
        lane.resumeTimer = undefined
        this.pump(sourceId, lane)
      }, lane.pausedUntil - now)
      return
    }
    while (lane.running < lane.concurrency && lane.queue.length > 0) {
      const job = lane.queue.shift()!
      lane.running++
      const signal = this.controller.signal
      const t0 = performance.now()
      this.run(job.url, lane, signal)
        .then((o) => {
          if (job.tally) {
            job.tally.requestMs += performance.now() - t0
            if (o.status === 'ok') job.tally.bytes += o.bytes.byteLength
          }
          job.resolve(o)
        }, job.reject)
        .finally(() => {
          lane.running--
          this.pump(sourceId, lane)
        })
    }
  }

  private async run(url: string, lane: SourceLane, signal: AbortSignal): Promise<FetchOutcome> {
    let lastReason = ''
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) throw new CancelledError()
      if (attempt > 1) {
        this.stats.retries++
        // Backoff, or longer while the source is paused by a 429 (Retry-After), which new requests wait for too
        const backoff = BACKOFF_BASE_MS * 2 ** (attempt - 2) * (0.5 + Math.random())
        await sleep(Math.max(backoff, lane.pausedUntil - Date.now()), signal)
      }
      this.stats.requests++
      let response: Response
      let bytes: ArrayBuffer | undefined
      // The timeout and the cancel cover the body too: a body that stalls or breaks off is retried like a network error
      const request = withTimeout(signal, TIMEOUT_MS)
      const tRequest = performance.now()
      try {
        response = await fetch(url, { signal: request.signal })
        if (response.ok) bytes = await response.arrayBuffer()
      } catch {
        if (signal.aborted) throw new CancelledError()
        this.stats.requestMs += performance.now() - tRequest
        lastReason = request.timedOut() ? 'timeout' : 'network error'
        this.decrease(lane)
        continue
      } finally {
        request.dispose()
      }

      if (bytes) {
        this.stats.requestMs += performance.now() - tRequest
        if (bytes.byteLength === 0) return { status: 'nodata', httpStatus: response.status }
        this.stats.bytes += bytes.byteLength
        this.increase(lane)
        return { status: 'ok', bytes }
      }

      const status = response.status
      if (status === 401 || status === 403) {
        throw new AuthError(status)
      }
      if (status === 429) {
        const retryAfter = Number(response.headers.get('Retry-After'))
        lane.pausedUntil = Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000)
        lastReason = 'rate limited (429)'
        this.decrease(lane)
        continue
      }
      if (status >= 500) {
        lastReason = `server error (${status})`
        this.decrease(lane)
        continue
      }
      // 404 and other 4xx: no data
      return { status: 'nodata', httpStatus: status }
    }
    console.warn(`Tile fetch failed after ${MAX_ATTEMPTS} attempts: ${maskUrl(url)} (${lastReason})`)
    return { status: 'transient', reason: lastReason }
  }

  // AIMD: +1 after `concurrency` consecutive successes, halve on errors
  private increase(lane: SourceLane) {
    lane.successStreak++
    if (lane.successStreak >= lane.concurrency && lane.concurrency < MAX_CONCURRENCY) {
      lane.concurrency++
      lane.successStreak = 0
    }
  }

  private decrease(lane: SourceLane) {
    lane.successStreak = 0
    lane.concurrency = Math.max(1, Math.floor(lane.concurrency / 2))
  }
}

/** A signal that aborts when `parent` aborts or after `ms` (AbortSignal.any is not available on older Safari) */
export const withTimeout = (parent: AbortSignal, ms: number) => {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = () => controller.abort()
  parent.addEventListener('abort', onAbort, { once: true })
  const id = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, ms)
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      clearTimeout(id)
      parent.removeEventListener('abort', onAbort)
    },
  }
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError())
    const id = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(id)
      reject(new CancelledError())
    }, { once: true })
  })
