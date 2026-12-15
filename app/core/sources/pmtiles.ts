/**
 * Reading of PMTiles v3 archives (https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md): the header, the
 * directories and the tile ids. Only what Mapterhorn's archives use: WebP tiles stored as they are, directories
 * plain or gzipped. No requests here (core/fetch/archiveTiles.ts makes them)
 */

/** The header and the root directory lie within these first bytes (spec) */
export const ARCHIVE_HEAD_BYTES = 16384

const HEADER_BYTES = 127
const MAGIC = 'PMTiles'
const COMPRESSION_NONE = 1
const COMPRESSION_GZIP = 2
const TILE_TYPE_WEBP = 4

export interface ArchiveHeader {
  rootOffset: number
  rootLength: number
  leavesOffset: number
  dataOffset: number
  gzip: boolean
}

/** `run` tiles from `id` on share one content; run 0: the entry points to a leaf directory */
export interface ArchiveEntry {
  id: number
  run: number
  offset: number
  length: number
}

/** Throws on anything the DL cannot read: the caller takes the tiles one by one instead */
export const parseArchiveHeader = (bytes: ArrayBuffer): ArchiveHeader => {
  if (bytes.byteLength < HEADER_BYTES) throw new Error('PMTiles: header too short')
  const view = new DataView(bytes)
  for (let i = 0; i < MAGIC.length; i++) {
    if (view.getUint8(i) !== MAGIC.charCodeAt(i)) throw new Error('PMTiles: not an archive')
  }
  if (view.getUint8(MAGIC.length) !== 3) throw new Error('PMTiles: unsupported version')
  const u64 = (at: number) => Number(view.getBigUint64(at, true))
  const directories = view.getUint8(97)
  if (directories !== COMPRESSION_NONE && directories !== COMPRESSION_GZIP) throw new Error('PMTiles: unsupported directory compression')
  if (view.getUint8(98) !== COMPRESSION_NONE || view.getUint8(99) !== TILE_TYPE_WEBP) throw new Error('PMTiles: unsupported tiles')
  return {
    rootOffset: u64(8),
    rootLength: u64(16),
    leavesOffset: u64(40),
    dataOffset: u64(56),
    gzip: directories === COMPRESSION_GZIP,
  }
}

const gunzip = async (bytes: BlobPart) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())

/** Entries of a directory, sorted by id */
export const parseDirectory = async (bytes: ArrayBuffer, gzip: boolean): Promise<ArchiveEntry[]> => {
  const data = gzip ? await gunzip(bytes) : new Uint8Array(bytes)
  let at = 0
  const varint = () => {
    let value = 0
    let scale = 1
    for (;;) {
      const b = data[at++]
      if (b === undefined) throw new Error('PMTiles: directory cut off')
      value += (b & 0x7F) * scale
      if (b < 0x80) return value
      scale *= 128
    }
  }
  const count = varint()
  const entries: ArchiveEntry[] = []
  let id = 0
  for (let i = 0; i < count; i++) {
    id += varint()
    entries.push({ id, run: 0, offset: 0, length: 0 })
  }
  for (const e of entries) e.run = varint()
  for (const e of entries) e.length = varint()
  entries.forEach((e, i) => {
    const v = varint()
    const before = entries[i - 1]
    // 0: right after the entry before
    e.offset = v === 0 && before ? before.offset + before.length : v - 1
  })
  return entries
}

/** Id of a tile: the tiles of the zooms below, then its place on the Hilbert curve of its zoom */
export const archiveTileId = (z: number, x: number, y: number) => {
  const n = 2 ** z
  let id = (4 ** z - 1) / 3
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = x & s ? 1 : 0
    const ry = y & s ? 1 : 0
    id += s * s * ((3 * rx) ^ ry)
    if (ry === 0) {
      if (rx === 1) {
        x = n - 1 - x
        y = n - 1 - y
      }
      [x, y] = [y, x]
    }
  }
  return id
}

/** The entry that holds `id` (a leaf directory's entry: the leaf to look in), or undefined */
export const findEntry = (entries: ArchiveEntry[], id: number): ArchiveEntry | undefined => {
  let lo = 0
  let hi = entries.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (entries[mid]!.id <= id) lo = mid + 1
    else hi = mid - 1
  }
  const e = entries[hi]
  return e && (e.run === 0 || id < e.id + e.run) ? e : undefined
}
