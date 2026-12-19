/**
 * Tiles of a DL read from the source's PMTiles archives (ADR 0018 §3b; Mapterhorn): neighbouring tiles come together
 * in one byte range, which takes far fewer requests than a tile each. The directories also tell which tiles exist, so
 * settleZoom asks for none.
 * - plan() groups the tiles of an output into ranges; a range is fetched when its first tile is asked for
 * - Archive requests bypass the browser's HTTP cache (Chrome handles the ranges of one URL in turn there), so fetched
 *   ranges are kept in a store of our own (dl/archiveCache.ts): overlapping chunks, chunks run again and later DLs read
 *   them from it. The head of each archive is asked for on every DL: its Last-Modified tells whether they still hold
 * - Whatever goes wrong with an archive (refused, not readable, replaced meanwhile), its tiles are fetched one by one
 *   from the source's tile URL
 */
import { ARCHIVE_HEAD_BYTES, archiveTileId, findEntry, parseArchiveHeader, parseDirectory } from '~/core/sources/pmtiles'
import type { ArchiveEntry, ArchiveHeader } from '~/core/sources/pmtiles'
import { CancelledError, isCancelled } from './cancelled'
import type { FetchScheduler } from './scheduler'
import type { FetchOutcome, TileCoord } from '~/types/fetch'
import type { RasterDemSource, TileArchives } from '~/types/sources'

/** Tiles this far apart or less (bytes) share a range */
const MERGE_GAP_BYTES = 64 * 1024
/** Longest range: what one failed request costs */
const MERGE_MAX_BYTES = 4 * 1024 * 1024

/** Part of an archive: a tile content or a leaf directory */
interface Content {
  offset: number
  length: number
}

/** The kept parts of one version of an archive, by their offset in it */
export interface StoredArchive {
  has: (offset: number) => boolean
  /** undefined: not kept */
  read: (offset: number) => Promise<ArrayBuffer | undefined>
  /** Keep the bytes from `start` on, which hold `contents` */
  add: (start: number, bytes: ArrayBuffer, contents: Content[]) => Promise<void>
}

/** Where the fetched ranges are kept (dl/archiveCache.ts) */
export interface ArchiveStore {
  /** `version`: the file's Last-Modified; what is kept of another version is dropped */
  open: (url: string, version?: string) => StoredArchive
}

interface Range {
  start: number
  end: number
  contents: Content[]
  /** The fetch, once asked for: whether the range is in the store now (false: it failed for now) */
  stored?: Promise<boolean>
  /** Failed after the scheduler's retries: its tiles are then asked for one by one */
  failed?: boolean
}

interface Archive {
  url: string
  header: ArchiveHeader
  root: ArchiveEntry[]
  leaves: Map<number, Promise<ArchiveEntry[]>>
  /** Of the first response: another one later means that the file was replaced and the offsets no longer hold */
  lastModified?: string
  store: StoredArchive
  /** Range of each planned tile content, by its offset */
  ranges: Map<number, Range>
}

type Located = { archive: Archive, offset: number, length: number }

export class ArchiveTiles {
  /** By URL; null: the source has no such file (a region without detail) */
  private archives = new Map<string, Promise<Archive | null>>()
  /** URLs of archives given up */
  private broken = new Set<string>()
  private closed = false

  constructor(
    private scheduler: FetchScheduler,
    private source: RasterDemSource,
    private config: TileArchives,
    private store: ArchiveStore,
  ) {}

  /**
   * Group the tiles of an output that are not kept yet into ranges. Tiles that are not planned (ancestors) get a range
   * of their own
   */
  async plan(tiles: TileCoord[]) {
    const located = await Promise.all(tiles.map(t => this.locate(t)))
    const perArchive = new Map<Archive, Map<number, number>>()
    for (const l of located) {
      if (!l || l === 'direct' || l.archive.ranges.has(l.offset) || l.archive.store.has(l.offset)) continue
      let contents = perArchive.get(l.archive)
      if (!contents) perArchive.set(l.archive, contents = new Map())
      contents.set(l.offset, l.length)
    }
    for (const [archive, contents] of perArchive) {
      let range: Range | undefined
      for (const [offset, length] of [...contents].sort((a, b) => a[0] - b[0])) {
        const end = offset + length
        if (range && offset - range.end <= MERGE_GAP_BYTES && end - range.start <= MERGE_MAX_BYTES) {
          range.end = Math.max(range.end, end)
          range.contents.push({ offset, length })
        } else {
          range = { start: offset, end, contents: [{ offset, length }] }
        }
        archive.ranges.set(offset, range)
      }
    }
  }

  /** Whether a tile exists, from the directories */
  async probe(t: TileCoord): Promise<FetchOutcome> {
    const l = await this.locate(t)
    if (l === 'direct') return this.direct(t)
    return l ? { status: 'ok', bytes: new ArrayBuffer(0) } : { status: 'nodata', httpStatus: 404 }
  }

  async fetch(t: TileCoord): Promise<FetchOutcome> {
    const l = await this.locate(t)
    if (l === 'direct') return this.direct(t)
    if (!l) return { status: 'nodata', httpStatus: 404 }
    const { archive, offset, length } = l
    try {
      const kept = await archive.store.read(offset)
      if (kept) return { status: 'ok', bytes: kept }
      let range = archive.ranges.get(offset)
      if (!range) archive.ranges.set(offset, range = { start: offset, end: offset + length, contents: [{ offset, length }] })
      // Only after the delayed refetch of dem.ts, so the retries do not multiply at once
      if (range.failed) return this.direct(t)
      if (!await (range.stored ??= this.fetchRange(archive, range))) return { status: 'transient', reason: 'archive range failed' }
      const bytes = await archive.store.read(offset)
      if (!bytes) throw new Error('fetched range not kept')
      return { status: 'ok', bytes }
    } catch (error) {
      this.giveUp(archive.url, error)
      return this.direct(t)
    }
  }

  /** Fetch the range of a planned tile ahead of its use. Failures are left to fetch(), which deals with them */
  async prefetch(t: TileCoord): Promise<void> {
    const l = await this.locate(t)
    if (!l || l === 'direct') return
    const range = l.archive.ranges.get(l.offset)
    if (range && !range.failed) await (range.stored ??= this.fetchRange(l.archive, range))
  }

  close() {
    this.closed = true
  }

  private direct({ z, x, y }: TileCoord) {
    return this.scheduler.fetch(this.source.id, `${this.source.id}/${z}/${x}/${y}`, this.source.url(z, x, y, ''))
  }

  /** Give an archive up, unless the DL itself ended (then the error goes on) */
  private giveUp(url: string, error: unknown) {
    if (isCancelled(error)) throw error
    if (this.closed) throw new CancelledError()
    if (this.broken.has(url)) return
    this.broken.add(url)
    console.warn(`Tile archive not usable, fetching single tiles: ${url} (${error instanceof Error ? error.message : String(error)})`)
  }

  /** undefined: no such tile; 'direct': its archive is given up */
  private async locate({ z, x, y }: TileCoord): Promise<Located | undefined | 'direct'> {
    const url = this.config.url(z, x, y)
    if (this.broken.has(url)) return 'direct'
    try {
      let opened = this.archives.get(url)
      if (!opened) this.archives.set(url, opened = this.open(url))
      const archive = await opened
      if (!archive) return undefined
      const id = archiveTileId(z, x, y)
      let entry = findEntry(archive.root, id)
      // Leaves may point to further leaves (the spec allows it; no more than a few levels)
      for (let depth = 0; entry?.run === 0; depth++) {
        if (depth >= 4) throw new Error('PMTiles: directories too deep')
        entry = findEntry(await this.leaf(archive, entry), id)
      }
      return entry && { archive, offset: archive.header.dataOffset + entry.offset, length: entry.length }
    } catch (error) {
      this.giveUp(url, error)
      return 'direct'
    }
  }

  private async open(url: string): Promise<Archive | null> {
    const outcome = await this.request(url, 0, ARCHIVE_HEAD_BYTES, 1)
    if (outcome.status === 'nodata' && outcome.httpStatus === 404) return null
    if (outcome.status !== 'ok') throw new Error('header request failed')
    const header = parseArchiveHeader(outcome.bytes)
    const rootEnd = header.rootOffset + header.rootLength
    if (rootEnd > outcome.bytes.byteLength) throw new Error('PMTiles: root directory cut off')
    const root = await parseDirectory(outcome.bytes.slice(header.rootOffset, rootEnd), header.gzip)
    const { lastModified } = outcome
    return { url, header, root, leaves: new Map(), lastModified, store: this.store.open(url, lastModified), ranges: new Map() }
  }

  private leaf(archive: Archive, entry: ArchiveEntry) {
    let leaf = archive.leaves.get(entry.offset)
    if (!leaf) {
      const start = archive.header.leavesOffset + entry.offset
      leaf = (async () => {
        const kept = await archive.store.read(start)
        const bytes = kept ?? await this.part(archive, start, start + entry.length, 1)
        if (!bytes) throw new Error('directory request failed')
        if (!kept) await archive.store.add(start, bytes, [{ offset: start, length: entry.length }])
        return parseDirectory(bytes, archive.header.gzip)
      })()
      archive.leaves.set(entry.offset, leaf)
    }
    return leaf
  }

  private async fetchRange(archive: Archive, range: Range): Promise<boolean> {
    const bytes = await this.part(archive, range.start, range.end, range.contents.length)
    if (this.closed) throw new CancelledError()
    range.failed = !bytes
    if (bytes) await archive.store.add(range.start, bytes, range.contents)
    return !!bytes
  }

  /** Bytes [start, end) of an opened archive; null when the request failed for now */
  private async part(archive: Archive, start: number, end: number, tiles: number): Promise<ArrayBuffer | null> {
    const outcome = await this.request(archive.url, start, end, tiles)
    if (outcome.status === 'transient') return null
    if (outcome.status !== 'ok' || outcome.bytes.byteLength !== end - start) throw new Error('range not served')
    if (outcome.lastModified !== archive.lastModified) throw new Error('file replaced during the download')
    return outcome.bytes
  }

  private request(url: string, start: number, end: number, tiles: number) {
    const range = `bytes=${start}-${end - 1}`
    return this.scheduler.fetch(this.config.connection, `${url}#${range}`, url, { range, noStore: true, backup: true, tiles })
  }
}
