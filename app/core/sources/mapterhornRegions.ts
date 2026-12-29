/**
 * Mapterhorn regional zooms (ADR 0018 §4). Everywhere: z0–12. Above that, per z6 tile, a regional PMTiles file
 * `6-{x}-{y}.pmtiles` holds z13 up to its own max zoom (13–18, measured 2026-12-12). The XYZ endpoint serves those
 * zooms too (the Preview uses it; a DL reads the archives, archiveUrl). The max zoom is read from the 127-byte PMTiles v3 header, with a single-range request
 * (the download host answers a preflight with 403; Range alone is CORS-safelisted).
 */

/** Zoom of the tiles a regional file covers */
export const REGION_ZOOM = 6

/** The highest zoom that is guaranteed everywhere */
export const PLANET_MAX_ZOOM = 12

/** Bytes of the PMTiles v3 header */
export const REGION_HEADER_RANGE = 'bytes=0-126'

export const regionUrl = (x: number, y: number) => `https://download.mapterhorn.com/${REGION_ZOOM}-${x}-${y}.pmtiles`

/** The archive that holds a tile: one file for the zooms found everywhere, the regional files above them */
export const archiveUrl = (z: number, x: number, y: number) => {
  const depth = z - REGION_ZOOM
  return z <= PLANET_MAX_ZOOM ? 'https://download.mapterhorn.com/planet.pmtiles' : regionUrl(x >> depth, y >> depth)
}

const HEADER_BYTES = 127
const MAGIC = 'PMTiles'
/** u64 little endian: number of tile contents */
const OFFSET_TILE_CONTENTS = 88
const OFFSET_MAX_ZOOM = 101

/**
 * Max zoom of a regional file from its header, or undefined when the file holds no detail: not a PMTiles v3 header,
 * or a file of one repeated tile (19 files of 299 B, addressed 4096 / contents 1 at z13, 2026-12-12)
 */
export const parseRegionMaxZoom = (bytes: ArrayBuffer): number | undefined => {
  if (bytes.byteLength < HEADER_BYTES) return undefined
  const view = new DataView(bytes)
  for (let i = 0; i < MAGIC.length; i++) {
    if (view.getUint8(i) !== MAGIC.charCodeAt(i)) return undefined
  }
  if (view.getUint8(MAGIC.length) !== 3) return undefined
  if (view.getBigUint64(OFFSET_TILE_CONTENTS, true) <= 1n) return undefined
  return view.getUint8(OFFSET_MAX_ZOOM)
}

/** List of the files with their max zooms (about 20 KB compressed, readable from other origins since 2026-12-29 at the latest) */
export const REGION_INDEX_URL = 'https://download.mapterhorn.com/download_urls.json'

/** A file of one repeated tile holds no detail (parseRegionMaxZoom): about 300 B, the smallest others have several KB */
const EMPTY_FILE_BYTES = 1000

/** Max zoom per region (`x/y`) from the list; anything unexpected in it is left out */
export const parseRegionIndex = (json: unknown): ReadonlyMap<string, number> => {
  const zooms = new Map<string, number>()
  const items = (json as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) return zooms
  for (const item of items as ({ name?: unknown, size?: unknown, max_zoom?: unknown } | null)[]) {
    const m = new RegExp(`^${REGION_ZOOM}-(\\d+)-(\\d+)\\.pmtiles$`).exec(String(item?.name))
    if (!m || typeof item?.max_zoom !== 'number' || !(Number(item.size) > EMPTY_FILE_BYTES)) continue
    zooms.set(`${m[1]}/${m[2]}`, Math.max(item.max_zoom, PLANET_MAX_ZOOM))
  }
  return zooms
}
