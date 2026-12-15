/**
 * Chunk results in the Origin Private File System (ADR 0013). Worker only (createSyncAccessHandle), except the cleanup
 * and removeOutFile. Each chunk is stored as raw f32 of its owned part, row by row.
 * One folder per page (`terraining-dl/<page id>`, tabStorage.ts), with `work` (chunks and assembled images, cleared
 * when a DL ends) and `out` (the finished files, until the next DL of the page): two tabs never clear each other's files
 */
const ROOT = 'terraining-dl'
const WORK = 'work'
const OUT = 'out'
/** The finished files of builds before the folder per page, shared by all tabs: removed by the cleanup */
const OLD_OUT_DIR = 'terraining-dl-out'

/** The page's folder; `page` is its id (tabStorage.ts) */
const pageDir = async (page: string) => {
  const root = await navigator.storage.getDirectory()
  const all = await root.getDirectoryHandle(ROOT, { create: true })
  return all.getDirectoryHandle(page, { create: true })
}

export const openDlDir = async (page: string) => (await pageDir(page)).getDirectoryHandle(WORK, { create: true })

export const clearDlDir = async (page: string) => {
  const dir = await pageDir(page)
  await dir.removeEntry(WORK, { recursive: true }).catch(() => undefined)
}

export const writeChunk = async (dir: FileSystemDirectoryHandle, name: string, data: Float32Array) => {
  const file = await dir.getFileHandle(name, { create: true })
  const handle = await file.createSyncAccessHandle()
  try {
    handle.truncate(0)
    const written = handle.write(data, { at: 0 })
    if (written !== data.byteLength) throw new Error(`OPFS: wrote ${written} of ${data.byteLength} bytes`)
    handle.flush()
  } finally {
    handle.close()
  }
}

/** `count` f32 starting at sample `at` of a file (rows of a chunk or an assembled image) */
export const readFloats = async (dir: FileSystemDirectoryHandle, name: string, at: number, count: number) => {
  const file = await dir.getFileHandle(name)
  const handle = await file.createSyncAccessHandle()
  try {
    const out = new Float32Array(count)
    const read = handle.read(out, { at: at * 4 })
    if (read !== count * 4) throw new Error(`OPFS: read ${read} of ${count * 4} bytes from ${name}`)
    return out
  } finally {
    handle.close()
  }
}

/** Sequential writer of a new file; close() must be called (also on errors) */
export const openAppender = async (dir: FileSystemDirectoryHandle, name: string) => {
  const file = await dir.getFileHandle(name, { create: true })
  const handle = await file.createSyncAccessHandle()
  handle.truncate(0)
  let at = 0
  return {
    append(data: ArrayBufferView) {
      const written = handle.write(data, { at })
      if (written !== data.byteLength) throw new Error(`OPFS: wrote ${written} of ${data.byteLength} bytes to ${name}`)
      at += written
    },
    close() {
      handle.flush()
      handle.close()
    },
    file: () => file.getFile(),
  }
}

/**
 * A file written and read in turn by this worker while it stays open (the tile ranges of a DL, archiveTiles.ts);
 * close() must be called before the folder is cleared
 */
export const openScratch = async (dir: FileSystemDirectoryHandle, name: string) => {
  const file = await dir.getFileHandle(name, { create: true })
  const handle = await file.createSyncAccessHandle()
  handle.truncate(0)
  let end = 0
  return {
    append(bytes: ArrayBuffer) {
      const at = end
      const written = handle.write(bytes, { at })
      if (written !== bytes.byteLength) throw new Error(`OPFS: wrote ${written} of ${bytes.byteLength} bytes to ${name}`)
      end += written
      return at
    },
    read(at: number, length: number) {
      const out = new ArrayBuffer(length)
      const read = handle.read(out, { at })
      if (read !== length) throw new Error(`OPFS: read ${read} of ${length} bytes from ${name}`)
      return out
    },
    close: () => handle.close(),
  }
}

/**
 * Finished files are kept in the page's `out` folder: the File handed to the page reads from it, so it is cleared at
 * the start of the page's next DL (not when this one ends), or by the cleanup once the page is gone
 */
/** Discard one output file before it is saved (main thread too: removeEntry needs no sync handle) */
export const removeOutFile = async (page: string, name: string) => {
  try {
    const root = await navigator.storage.getDirectory()
    const dir = await (await (await root.getDirectoryHandle(ROOT)).getDirectoryHandle(page)).getDirectoryHandle(OUT)
    await dir.removeEntry(name)
  } catch {
    // Already gone
  }
}

export const openOutDir = async (page: string) => {
  const dir = await pageDir(page)
  await dir.removeEntry(OUT, { recursive: true }).catch(() => undefined)
  return dir.getDirectoryHandle(OUT, { create: true })
}

/**
 * Remove the folders of pages that are gone (closed, reloaded or crashed: their files can no longer be saved), and
 * whatever else is in the root (files of older builds). `inUse` tells a page that is still open
 */
export const removeGoneDlDirs = async (inUse: (page: string) => Promise<boolean>) => {
  const root = await navigator.storage.getDirectory()
  await root.removeEntry(OLD_OUT_DIR, { recursive: true }).catch(() => undefined)
  const all = await root.getDirectoryHandle(ROOT).catch(() => undefined)
  if (!all) return
  const names: string[] = []
  for await (const name of all.keys()) names.push(name)
  for (const name of names) {
    // Asked just before removing: a page that opened meanwhile holds its lock already
    if (!await inUse(name)) await all.removeEntry(name, { recursive: true }).catch(() => undefined)
  }
}
