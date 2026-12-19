// A small picture of the map as it is on screen, with the area frame (the preview history)

import { useMapbox } from './state'

/** Longest side of the picture (px) */
const MAX_SIDE = 320
const QUALITY = 0.75
/** Without a drawn frame by then (the page in the background, no WebGL) there is no picture */
const TIMEOUT_MS = 2000

/**
 * JPEG data URL of the next frame the map draws, or undefined. The canvas can only be read while a frame is being
 * drawn. Call before the map is hidden or in the same task: a hidden map keeps its size until then
 */
export const captureMap = () => new Promise<string | undefined>((resolve) => {
  const map = useMapbox().value.map
  if (!map) return resolve(undefined)
  const timer = setTimeout(() => {
    map.off('render', draw)
    resolve(undefined)
  }, TIMEOUT_MS)
  const draw = () => {
    clearTimeout(timer)
    try {
      const source = map.getCanvas()
      const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(source.width * scale))
      canvas.height = Math.max(1, Math.round(source.height * scale))
      const ctx = canvas.getContext('2d')!
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/jpeg', QUALITY))
    } catch {
      resolve(undefined)
    }
  }
  map.once('render', draw)
  map.triggerRepaint()
})
