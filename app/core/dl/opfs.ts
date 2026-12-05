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
