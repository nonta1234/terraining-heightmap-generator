/**
 * Images of the user for the ground of the realistic colors (ADR 0025), in IndexedDB: too large for localStorage. One
 * record per material, so that two browser tabs do not drop each other's. Everything here rejects when the storage is
 * full or blocked (private mode)
 */
import { GROUND_MATERIALS, type GroundMaterial, type GroundTexture, type GroundTextures } from '~/types/preview'

const DB_NAME = 'terraining'
const DB_VERSION = 1
const STORE = 'ground-textures'

const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open(DB_NAME, DB_VERSION)
  request.onupgradeneeded = () => request.result.createObjectStore(STORE)
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
  request.onblocked = () => reject(new Error('The storage is in use by another tab'))
})

/** Run requests in one transaction; done once it is written */
const transact = async <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => T): Promise<T> => {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const result = run(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

const isTexture = (v: unknown): v is GroundTexture =>
  !!v && typeof v === 'object' && (v as GroundTexture).blob instanceof Blob && typeof (v as GroundTexture).name === 'string'

/** The saved images; records that do not read as one are left out */
export const readGroundTextures = async (): Promise<GroundTextures> => {
  const requests = await transact('readonly', store => GROUND_MATERIALS.map(m => [m, store.get(m) as IDBRequest<unknown>] as const))
  return Object.fromEntries(requests.flatMap(([m, r]) => (isTexture(r.result) ? [[m, r.result]] : [])))
}

/** Save the image of a material, or delete it (undefined) */
export const writeGroundTexture = async (material: GroundMaterial, texture: GroundTexture | undefined) => {
  await transact('readwrite', (store) => {
    if (texture) store.put(texture, material)
    else store.delete(material)
  })
}
