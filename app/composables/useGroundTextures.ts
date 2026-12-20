// Images of the user for the ground of the realistic colors (ADR 0025): display only, kept in this browser (IndexedDB),
// never sent anywhere. A material with an image uses it; without one it looks as it does by default.
// Module level: the viewer (preview/display.ts) and the Settings tab share them.

import { cropGroundImage } from '~/core/preview/groundImage'
import { readGroundTextures, writeGroundTexture } from '~/core/storage/groundTextures'
import { GROUND_MATERIALS, type GroundImages, type GroundMaterial, type GroundTextures } from '~/types/preview'

/** File types offered and taken */
export const GROUND_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
const MAX_FILE_MB = 20

const textures = shallowRef<GroundTextures>({})
/** What went wrong with the last change of a material, in words for the user */
const messages = reactive<Partial<Record<GroundMaterial, string>>>({})
/** Bumped by every change of a material: an image still being read for an older one is dropped */
const changes: Record<GroundMaterial, number> = { rock: 0, grass: 0, sand: 0, desert: 0 }

/** The images for the viewer; the same object until one changes */
export const groundImages = computed<GroundImages>(() =>
  Object.fromEntries(GROUND_MATERIALS.flatMap((m) => {
    const t = textures.value[m]
    return t ? [[m, t.blob]] : []
  })))

let loading: Promise<void> | undefined
/** Read the saved images, once; without a working storage there are none. Every change waits for it */
export const loadGroundTextures = () => loading ??= readGroundTextures().then((saved) => {
  if (Object.keys(saved).length) textures.value = saved
}).catch(() => {})

const replace = (material: GroundMaterial, texture: GroundTextures[GroundMaterial]) => {
  const { [material]: _, ...others } = textures.value
  textures.value = texture ? { ...others, [material]: texture } : others
}

/** Use an image file for a material. One that cannot be used leaves the material as it is, with a message */
const choose = async (material: GroundMaterial, file: File) => {
  const change = ++changes[material]
  messages[material] = undefined
  if (!(GROUND_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    messages[material] = 'Use a PNG, JPEG or WebP image.'
    return
  }
  if (file.size > MAX_FILE_MB * 1024 * 1024) {
    messages[material] = `The image is too large (up to ${MAX_FILE_MB} MB).`
    return
  }
  let blob: Blob
  try {
    await loadGroundTextures()
    blob = await cropGroundImage(file)
  } catch {
    if (change === changes[material]) messages[material] = 'The image could not be read.'
    return
  }
  if (change !== changes[material]) return
  const texture = { blob, name: file.name }
  replace(material, texture)
  try {
    await writeGroundTexture(material, texture)
  } catch {
    if (change === changes[material]) messages[material] = 'The image could not be saved in this browser. It is used until the page is closed.'
  }
}

/** Back to the default look of a material */
const reset = async (material: GroundMaterial) => {
  const change = ++changes[material]
  messages[material] = undefined
  await loadGroundTextures()
  if (change !== changes[material]) return
  replace(material, undefined)
  try {
    await writeGroundTexture(material, undefined)
  } catch {
    if (change === changes[material]) messages[material] = 'The saved image could not be deleted. It may come back the next time.'
  }
}

export const useGroundTextures = () => {
  void loadGroundTextures()
  return { textures: readonly(textures), messages: readonly(messages), choose, reset }
}
