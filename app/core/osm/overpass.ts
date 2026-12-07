// Roads and railways from the Overpass API (ADR 0016, user decision 2026-12-01: what the CS road / rail plugin uses).
// The public instances are overloaded (2026): one request at a time, wait on 429 as /api/status says, retry sparingly,
// and change to the second instance when the first keeps failing. JSON for reading; the .osm is written by write.ts.
// Tags and shape only (out body, user decision 2026-12-07)

export const OVERPASS_HOSTS = ['https://overpass-api.de', 'https://overpass.private.coffee'] as const

/** Footways and the like, left out with "Exclude paths" */
export const PATH_HIGHWAYS = ['footway', 'path', 'cycleway', 'steps', 'pedestrian', 'bridleway', 'corridor'] as const

export interface Box {
  west: number
  east: number
  north: number
  south: number
}

export interface OsmJsonNode {
  type: 'node'
  id: number
  lat: number
  lon: number
  tags?: Record<string, string>
}

export interface OsmJsonWay {
  type: 'way'
  id: number
  nodes: number[]
  tags?: Record<string, string>
}

export type OsmJsonElement = OsmJsonNode | OsmJsonWay

const f7 = (v: number) => v.toFixed(7)

export const buildQuery = (b: Box, excludePaths: boolean) => {
  const highway = excludePaths ? `way[highway][highway!~"^(${PATH_HIGHWAYS.join('|')})$"]` : 'way[highway]'
  return `[out:json][timeout:180][bbox:${f7(b.south)},${f7(b.west)},${f7(b.north)},${f7(b.east)}];
(${highway};way[railway];);
(._;>;);
out body;`
}

/** Splits a wide box into parts of at most maxDeg on each side (fewer timeouts on the public instances) */
export const splitBox = (b: Box, maxDeg = 0.25): Box[] => {
  const nx = Math.max(1, Math.ceil((b.east - b.west) / maxDeg))
  const ny = Math.max(1, Math.ceil((b.north - b.south) / maxDeg))
  const out: Box[] = []
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      out.push({
        west: b.west + (b.east - b.west) * i / nx,
        east: b.west + (b.east - b.west) * (i + 1) / nx,
        north: b.north - (b.north - b.south) * j / ny,
        south: b.north - (b.north - b.south) * (j + 1) / ny,
      })
    }
  }
  return out
}

export class OverpassError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'OverpassError'
  }
}

const cancelled = () => {
  const e = new Error('Cancelled')
  e.name = 'CancelledError'
  return e
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(cancelled())
  const id = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => {
    clearTimeout(id)
    reject(cancelled())
  }, { once: true })
})

const RETRY_LIMIT = 3
const WAIT_DEFAULT_S = 15
const WAIT_MAX_S = 120

/** Seconds until a slot is free, from /api/status ("… in 12 seconds."); the default when it does not say */
const slotWait = async (host: string, signal: AbortSignal) => {
  try {
    const text = await (await fetch(`${host}/api/status`, { signal })).text()
    const waits = [...text.matchAll(/in (-?\d+) seconds/g)].map(m => Number(m[1]))
    if (/slots? available now/i.test(text)) return 1
    if (waits.length) return Math.min(WAIT_MAX_S, Math.max(1, Math.min(...waits) + 1))
  } catch {
    if (signal.aborted) throw cancelled()
  }
  return WAIT_DEFAULT_S
}

/**
 * One query, with waiting and retries on one instance, then the next instance. onWait tells the seconds being waited
 * (the panel shows it)
 */
export const runQuery = async (query: string, signal: AbortSignal, onWait?: (host: string, seconds: number) => void): Promise<OsmJsonElement[]> => {
  let last: Error | undefined
  for (const host of OVERPASS_HOSTS) {
    for (let attempt = 0; attempt <= RETRY_LIMIT; attempt++) {
      try {
        const res = await fetch(`${host}/api/interpreter`, {
          method: 'POST',
          body: new URLSearchParams({ data: query }),
          signal,
        })
        if (res.status === 429 || res.status === 504) throw new OverpassError(`Overpass returned HTTP ${res.status}`, res.status)
        if (!res.ok) throw new OverpassError(`Overpass returned HTTP ${res.status}`, res.status)
        const json = await res.json() as { elements?: OsmJsonElement[], remark?: string }
        // A query that runs out of time or memory still answers 200, with a remark
        if (json.remark && /error/i.test(json.remark)) throw new OverpassError(`Overpass: ${json.remark}`)
        return json.elements ?? []
      } catch (e) {
        if (signal.aborted) throw cancelled()
        last = e as Error
        // A bad request does not get better elsewhere
        if (e instanceof OverpassError && e.status === 400) throw e
        if (attempt === RETRY_LIMIT) break
        const wait = e instanceof OverpassError && e.status === 429 ? await slotWait(host, signal) : WAIT_DEFAULT_S * (attempt + 1)
        onWait?.(host, wait)
        await sleep(wait * 1000, signal)
      }
    }
  }
  throw last ?? new OverpassError('Overpass failed')
}
