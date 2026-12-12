// Whether a key works for the terrain the Preview fetches (user decision 2026-12-10): a request for the TileJSON of the
// same dataset (about 1 KB; a plan or a URL restriction that keeps the key from that data shows too). Asked only when a
// key is entered (pasted, or the field left / Enter), never at start, and once per key in this page: the answer is kept
// in memory. The URLs carry the key, so they are never logged.
// Mapbox answers 401 / 403 without CORS headers, so the browser sees only a failed request there: its token is asked
// first of the Tokens API (200 with CORS and a code, measured 2026-12-10), and the TileJSON only for a valid token. A
// valid token whose TileJSON fails is then refused for this site or this data (URL restriction, scopes)

export type KeyService = 'maptiler' | 'mapbox'
/** valid: the TileJSON came; refused: the key itself was refused; restricted (Mapbox): a valid token, but not for the
 * terrain from this site; unknown: no answer or another status (the key is not judged) */
export type KeyCheck = 'valid' | 'refused' | 'restricted' | 'unknown'

const PROBE: Record<KeyService, (key: string) => string> = {
  maptiler: key => `https://api.maptiler.com/tiles/terrain-rgb-v2/tiles.json?key=${encodeURIComponent(key)}`,
  mapbox: key => `https://api.mapbox.com/v4/mapbox.mapbox-terrain-dem-v1.json?access_token=${encodeURIComponent(key)}`,
}
const TIMEOUT_MS = 10_000

/** Answers (and checks under way) per service and key; "unknown" is not kept, so it is asked again next time */
const answers = new Map<string, Promise<KeyCheck>>()

const TOKEN_API = (key: string) => `https://api.mapbox.com/tokens/v2?access_token=${encodeURIComponent(key)}`

const ask = async (service: KeyService, key: string): Promise<KeyCheck> => {
  if (service === 'mapbox') {
    try {
      const res = await fetch(TOKEN_API(key), { signal: AbortSignal.timeout(TIMEOUT_MS) })
      if (!res.ok) return 'unknown'
      const { code } = await res.json() as { code?: string }
      if (code !== 'TokenValid') return 'refused'
    } catch {
      return 'unknown'
    }
    try {
      const res = await fetch(PROBE.mapbox(key), { signal: AbortSignal.timeout(TIMEOUT_MS) })
      return res.ok ? 'valid' : 'restricted'
    } catch {
      // The Tokens API answered just before, so a failure here is the refusal without CORS headers
      return 'restricted'
    }
  }
  try {
    const res = await fetch(PROBE[service](key), { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (res.ok) return 'valid'
    if (res.status === 401 || res.status === 403) return 'refused'
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

export const checkKey = (service: KeyService, key: string): Promise<KeyCheck> => {
  const id = `${service}:${key}`
  let answer = answers.get(id)
  if (!answer) {
    answer = ask(service, key)
    answers.set(id, answer)
    void answer.then((a) => {
      if (a === 'unknown') answers.delete(id)
    })
  }
  return answer
}
