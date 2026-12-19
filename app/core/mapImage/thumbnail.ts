/**
 * Small map picture of an area for the preview history: north up, 256 px, the area in the middle. Always OpenFreeMap,
 * whatever the map image source of the Download tab (user decision 2026-12-20): no key, its terms let the picture be
 * kept, and all pictures look alike. MapLibre draws it here (ofmRenderer.ts), the same on every device
 */
import { withTimeout } from '~/core/fetch/scheduler'
import { areaInWorldCoords } from '~/utils/areaShape'
import { createOfmRenderer } from './ofmRenderer'
import { attributionOf, MAP_IMAGE_STYLES } from './styles'

/** Side of the picture (px) */
const SIDE = 256
/** MapLibre's zooms count tiles of this side (px) */
const ZOOM_TILE = 512
/** The picture's side over the box around the rotated area */
const ROOM = 1.5
const JPEG_QUALITY = 0.8
const TIMEOUT_MS = 30_000
const MAX_ZOOM = 19
const STYLE = MAP_IMAGE_STYLES.openfreemap[0]!

export const THUMBNAIL_ATTRIBUTION = attributionOf('openfreemap', STYLE)

interface ThumbnailArea {
  lng: number
  lat: number
  sizeKm: number
  heightKm: number
  angle: number
}

/** JPEG data URL */
export const makeThumbnail = async ({ lng, lat, sizeKm, heightKm, angle }: ThumbnailArea): Promise<string> => {
  const { width, height } = areaInWorldCoords(lng, lat, sizeKm, heightKm, ZOOM_TILE)
  const r = angle * Math.PI / 180
  const [cos, sin] = [Math.abs(Math.cos(r)), Math.abs(Math.sin(r))]
  const box = Math.max(width * cos + height * sin, width * sin + height * cos)
  const zoom = Math.min(Math.max(Math.log2(SIDE / (box * ROOM)), 0), MAX_ZOOM)

  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SIDE
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  const request = withTimeout(new AbortController().signal, TIMEOUT_MS)
  try {
    const renderer = await createOfmRenderer(STYLE.id, SIDE, request.signal)
    try {
      const image = await renderer.render(lng, lat, zoom, 0)
      ctx.drawImage(image, 0, 0, SIDE, SIDE)
      image.close()
    } finally {
      renderer.dispose()
    }
  } finally {
    request.dispose()
  }
  return canvas.toDataURL('image/jpeg', JPEG_QUALITY)
}
