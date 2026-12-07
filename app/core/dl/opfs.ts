/**
 * Chunk results in the Origin Private File System (ADR 0013). Worker only (createSyncAccessHandle).
 * Each chunk is stored as raw f32 of its owned part, row by row.
 */
const DIR = 'terraining-dl'

export const openDlDir = async () => {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(DIR, { create: true })
}

export const clearDlDir = async () => {
  const root = await navigator.storage.getDirectory()
  await root.removeEntry(DIR, { recursive: true }).catch(() => undefined)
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

/** The whole file as f32 */
export const readChunk = async (dir: FileSystemDirectoryHandle, name: string) => {
  const file = await dir.getFileHandle(name)
  const handle = await file.createSyncAccessHandle()
  try {
    const out = new Float32Array(handle.getSize() / 4)
    handle.read(out, { at: 0 })
    return out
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
 * Finished files are kept in their own directory: the File handed to the page reads from it, so it is cleared at the
 * start of the next DL (not when this one ends)
 */
const OUT_DIR = 'terraining-dl-out'

/** Discard one output file before it is saved (main thread too: removeEntry needs no sync handle) */
export const removeOutFile = async (name: string) => {
  const root = await navigator.storage.getDirectory()
  const dir = await root.getDirectoryHandle(OUT_DIR).catch(() => undefined)
  await dir?.removeEntry(name).catch(() => undefined)
}

export const openOutDir = async () => {
  const root = await navigator.storage.getDirectory()
  await root.removeEntry(OUT_DIR, { recursive: true }).catch(() => undefined)
  return root.getDirectoryHandle(OUT_DIR, { create: true })
}
