/**
 * Byte ranges of tile archives (fetch/archiveTiles.ts), kept in the page's OPFS folder (opfs.ts). A running DL reads
 * its overlapping chunks from here; afterwards what fits the user's limit ("Cache for Mapterhorn", Settings) stays for
 * the next DLs of the page, the rest is removed. Limit 0: nothing stays. Coordinator worker only.
 * - Ranges are appended to files of about FILE_BYTES; the least recently used files go first
 * - A running DL may go over the limit (it needs its tiles); the limit is applied when it ends
 * - The index is in memory: the files of a worker or page that is gone are never read again
 */
import { clearTilesDir, openTilesDir } from './opfs'
import { CancelledError } from '~/core/fetch/cancelled'
import type { ArchiveStore, StoredArchive } from '~/core/fetch/archiveTiles'

const FILE_BYTES = 16 * 1024 * 1024
/** Less free storage than this after a DL, or beside what a DL needs: nothing is kept */
const MIN_FREE_BYTES = 1024 ** 3

interface CacheFile {
  name: string
  bytes: number
  /** The DL that used it last */
  session: number
  /** Open while a DL runs */
  handle?: Promise<FileSystemSyncAccessHandle>
}

interface ArchiveIndex {
  /** Last-Modified; undefined: not known, so never valid for another DL */
  version?: string
  session: number
  /** By the offset in the archive */
  entries: Map<number, { file: CacheFile, at: number, length: number }>
}

/** Free storage of this origin; undefined where the browser does not tell */
const freeBytes = async () => {
  try {
    const { quota, usage } = await navigator.storage.estimate()
    return quota === undefined || usage === undefined ? undefined : quota - usage
  } catch {
    return undefined
  }
}

export class ArchiveCache implements ArchiveStore {
  private dir?: FileSystemDirectoryHandle
  private files = new Set<CacheFile>()
  private archives = new Map<string, ArchiveIndex>()
  private current?: CacheFile
  private limit = 0
  private session = 0
  private active = false
  private fileCount = 0
  /** Appends run one after the other */
  private writing: Promise<unknown> = Promise.resolve()
  /** Trims run one after the other, and before the next DL */
  private trimming: Promise<unknown> = Promise.resolve()

  /** Start of a DL. `need`: the storage its other files take, for which the cache makes room */
  async begin(page: string, limit: number, need: number) {
    this.active = true
    this.session++
    this.limit = limit
    await this.trimming
    if (!this.dir) {
      // Left by a worker that failed: its index is gone
      await clearTilesDir(page)
      this.dir = await openTilesDir(page)
    }
    if (this.files.size > 0 && await this.short(need + MIN_FREE_BYTES)) await this.trim(0)
  }

  /** End of a DL, also a failed or cancelled one */
  async end() {
    if (!this.active) return
    // Reads and writes still under way end with CancelledError
    this.session++
    await this.writing
    await this.closeFiles()
    this.active = false
    await this.queueTrim(await this.short(MIN_FREE_BYTES) ? 0 : this.limit)
  }

  /** The limit was changed in Settings: applied at once, or when the running DL ends */
  async setLimit(bytes: number) {
    this.limit = bytes
    if (!this.active) await this.queueTrim(bytes)
  }

  open(url: string, version?: string): StoredArchive {
    const session = this.session
    let index = this.archives.get(url)
    // Another version: the offsets no longer hold
    if (!index || index.version !== version || (version === undefined && index.session !== session)) {
      this.archives.set(url, index = { version, session, entries: new Map() })
    }
    const { entries } = index
    return {
      has: (offset) => {
        const entry = entries.get(offset)
        if (entry) entry.file.session = session
        return !!entry
      },
      read: async (offset) => {
        const entry = entries.get(offset)
        if (!entry) return undefined
        const handle = await this.handleOf(entry.file, session)
        this.check(session)
        entry.file.session = session
        const out = new ArrayBuffer(entry.length)
        const read = handle.read(out, { at: entry.at })
        if (read !== entry.length) throw new Error(`OPFS: read ${read} of ${entry.length} bytes of a cached tile`)
        return out
      },
      add: (start, bytes, contents) => {
        const written = this.writing.then(async () => {
          const { file, at } = await this.append(bytes, session)
          for (const c of contents) entries.set(c.offset, { file, at: at + c.offset - start, length: c.length })
        })
        this.writing = written.catch(() => undefined)
        return written
      },
    }
  }

  private check(session: number) {
    if (!this.active || session !== this.session) throw new CancelledError()
  }

  private async append(bytes: ArrayBuffer, session: number) {
    this.check(session)
    let file = this.current
    if (!file || (file.bytes > 0 && file.bytes + bytes.byteLength > FILE_BYTES)) {
      file = { name: `${this.fileCount++}.bin`, bytes: 0, session }
      this.files.add(file)
      this.current = file
    }
    const handle = await this.handleOf(file, session)
    this.check(session)
    const at = file.bytes
    const write = () => {
      const written = handle.write(bytes, { at })
      if (written !== bytes.byteLength) throw new Error(`OPFS: wrote ${written} of ${bytes.byteLength} bytes of a range`)
    }
    try {
      write()
    } catch {
      // Most likely no storage left: once more without what earlier DLs left
      for (const f of [...this.files]) if (f.session !== session && f !== file) await this.remove(f)
      this.check(session)
      write()
    }
    file.bytes += bytes.byteLength
    file.session = session
    return { file, at }
  }

  private handleOf(file: CacheFile, session: number) {
    this.check(session)
    return file.handle ??= (async () => {
      const entry = await this.dir!.getFileHandle(file.name, { create: true })
      return entry.createSyncAccessHandle()
    })()
  }

  private async closeFiles() {
    // The next DL starts a new file, so that files hold the tiles of one DL and go by its age
    this.current = undefined
    await Promise.all([...this.files].map(f => this.closeFile(f)))
  }

  private async closeFile(file: CacheFile) {
    const handle = await file.handle?.catch(() => undefined)
    handle?.close()
    file.handle = undefined
  }

  private async short(bytes: number) {
    const free = await freeBytes()
    return free !== undefined && free < bytes
  }

  private queueTrim(limit: number) {
    const done = this.trimming.then(() => this.trim(limit))
    this.trimming = done.catch(() => undefined)
    return this.trimming
  }

  private async trim(limit: number) {
    const live = new Set<CacheFile>()
    for (const { entries } of this.archives.values()) for (const e of entries.values()) live.add(e.file)
    for (const f of [...this.files]) if (!live.has(f)) await this.remove(f)
    let total = 0
    for (const f of this.files) total += f.bytes
    for (const f of [...this.files].sort((a, b) => a.session - b.session)) {
      if (total <= limit) break
      total -= f.bytes
      await this.remove(f)
    }
  }

  private async remove(file: CacheFile) {
    this.files.delete(file)
    for (const { entries } of this.archives.values()) {
      for (const [offset, e] of entries) if (e.file === file) entries.delete(offset)
    }
    await this.closeFile(file)
    await this.dir?.removeEntry(file.name).catch(() => undefined)
  }
}
