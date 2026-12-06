// Place search for the Ver3 header: MapTiler Geocoding API with the user's MapTiler key (user decision 2026-12-06).
// One request per search (the UI searches on Enter, not on each keystroke), so it barely touches the free quota.
// Never log the request URL: it carries the key

export interface PlaceResult {
  id: string
  /** Main name, e.g. "Tokyo" */
  name: string
  /** Full name with the region and country */
  fullName: string
  /** [lng, lat] */
  center: [number, number]
}

export class PlaceSearchError extends Error {
  constructor(public readonly kind: 'no-key' | 'bad-key' | 'network', message: string) {
    super(message)
  }
}

interface GeocodingFeature {
  id: string
  text?: string
  place_name?: string
  center: [number, number]
}

export const searchPlaces = async (query: string, key: string | undefined, signal?: AbortSignal): Promise<PlaceResult[]> => {
  if (!key) throw new PlaceSearchError('no-key', 'Set a MapTiler API key in Settings to search places.')
  const params = new URLSearchParams({
    key,
    limit: '5',
    // Searched on Enter with the whole text: match it as typed, not as the start of a longer word
    autocomplete: 'false',
    // Names in the browser's language when MapTiler has them
    language: navigator.language.split('-')[0] || 'en',
  })
  const url = `https://api.maptiler.com/geocoding/${encodeURIComponent(query)}.json?${params}`
  let res: Response
  try {
    res = await fetch(url, { signal })
  }
  catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new PlaceSearchError('network', 'Could not reach the place search. Check the connection.')
  }
  if (res.status === 401 || res.status === 403) throw new PlaceSearchError('bad-key', 'The MapTiler API key was refused.')
  if (!res.ok) throw new PlaceSearchError('network', `Place search failed (${res.status}).`)
  const data = await res.json() as { features?: GeocodingFeature[] }
  return (data.features ?? []).map(f => ({
    id: f.id,
    name: f.text ?? f.place_name ?? '',
    fullName: f.place_name ?? f.text ?? '',
    center: f.center,
  }))
}
