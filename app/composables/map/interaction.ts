// Pointer handling of the area frame on the map: the drags (move, rotate, resize), their cursors and the resize
// hover highlight. The drag state lives here; every change goes through setGrid (sync.ts)

import * as turf from '@turf/turf'
import type { Feature, LineString, Position, GeoJsonProperties } from 'geojson'
import type { Map as MapboxMap, MapMouseEvent, MapTouchEvent } from 'mapbox-gl'
import { LAYER } from './ids'
import { ROTATE_CURSOR } from './layers'
import { useMapbox } from './state'
import { getGridAngle, setGrid } from './sync'

type PointerEvent = MapMouseEvent | MapTouchEvent
type GridState = 'none' | 'isMove' | 'isRotate' | 'isResize'

const mapbox = useMapbox()
const area = useArea()
let map: MapboxMap
let canvas: HTMLElement
let gridState: GridState = 'none'
let prevAngle = 0
let animationFrameId: number | null = null

const sizeRange = computed(() => areaSizeOf(area.preset))

/** Drop the drag step still waiting for its frame: at the end of a drag it would undo the final position */
function cancelFrame() {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId)
    animationFrameId = null
  }
}

/**
 * End a touch drag on touchend, or on touchcancel (an iOS system gesture, an alert): without it the drag stayed bound,
 * and the next pan of the map moved the area. A cancel has no position, so the end gets no event
 */
function onceTouchEnd(end: (e?: MapTouchEvent) => void) {
  const handler = (e: MapTouchEvent) => {
    map.off('touchend', handler)
    map.off('touchcancel', handler)
    end(e.type === 'touchend' ? e : undefined)
  }
  map.on('touchend', handler)
  map.on('touchcancel', handler)
}

function onMove(e: PointerEvent) {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId)
  }
  animationFrameId = requestAnimationFrame(() => {
    setGrid([e.lngLat.lng, e.lngLat.lat], false)
    animationFrameId = null
  })
}

function onUp(e?: PointerEvent) {
  cancelFrame()
  if (e) setGrid([e.lngLat.lng, e.lngLat.lat], false)
  map.off('mousemove', onMove)
  map.off('touchmove', onMove)
  gridState = 'none'
}

function onRotateStart(e: PointerEvent) {
  gridState = 'isRotate'
  map.scrollZoom.disable()
  const point1 = [area.lng, area.lat]
  const point2 = [e.lngLat.lng, e.lngLat.lat]
  prevAngle = turf.rhumbBearing(point1, point2)
}

function onRotate(e: PointerEvent) {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId)
  }
  const rotate = () => {
    const point1 = [area.lng, area.lat]
    const point2 = [e.lngLat.lng, e.lngLat.lat]
    const currentAngle = turf.rhumbBearing(point1, point2)
    const delta = currentAngle - prevAngle
    area.angle = area.angle + delta
    setGrid([area.lng, area.lat], false)
    area.angle = getGridAngle()
    prevAngle = currentAngle
  }
  animationFrameId = requestAnimationFrame(() => {
    rotate()
    animationFrameId = null
  })
}

function onRotateEnd() {
  cancelFrame()
  setGrid([area.lng, area.lat], false)
  area.angle = getGridAngle()
  canvas.style.cursor = ''
  map.off('mousemove', onRotate)
  map.off('touchmove', onRotate)
  map.scrollZoom.enable()
  gridState = 'none'
}

let lineString: Feature<LineString, GeoJsonProperties>

function getFarthestLineString(coordinates: Position[][], point: turf.Coord) {
  let farthestLineString: Feature<LineString, GeoJsonProperties> | undefined
  let maxDistance = 0

  for (const c of coordinates) {
    const line = turf.lineString(c)
    const distance = turf.pointToLineDistance(point, line)
    if (distance > maxDistance) {
      maxDistance = distance
      farthestLineString = line
    }
  }
  return farthestLineString as Feature<LineString, GeoJsonProperties>
}

function onResizeStart(e: PointerEvent) {
  gridState = 'isResize'
  map.scrollZoom.disable()
  const features = map.queryRenderedFeatures(e.point, {
    layers: [LAYER.sideLines],
  })
  if (features.length > 0) {
    const lineStringGeometry = features[0]!.geometry
    if (lineStringGeometry.type === 'MultiLineString') {
      lineString = getFarthestLineString(lineStringGeometry.coordinates, [e.lngLat.lng, e.lngLat.lat])
    }
  }
}

function onResize(e: PointerEvent) {
  if (animationFrameId) {
    cancelAnimationFrame(animationFrameId)
  }
  const resize = () => {
    let distance = turf.pointToLineDistance([e.lngLat.lng, e.lngLat.lat], lineString, { units: 'kilometers' })
    if (distance < sizeRange.value.min) { distance = sizeRange.value.min }
    if (distance > sizeRange.value.max) { distance = sizeRange.value.max }
    // No height ratio (user decision 2026-12-07): the height scale stays as set
    area.sizeKm = distance
    setGrid([area.lng, area.lat], false)
  }
  animationFrameId = requestAnimationFrame(() => {
    resize()
    animationFrameId = null
  })
}

function onResizeEnd() {
  cancelFrame()
  setGrid([area.lng, area.lat], false)
  canvas.style.cursor = ''
  map.off('mousemove', onResize)
  map.off('touchmove', onResize)
  map.scrollZoom.enable()
  gridState = 'none'
}

/** The foot of the rotate handle's stem lies on the top edge; there the handle wins over resizing */
function onRotateHandle(point: { x: number, y: number }) {
  return !!map.queryRenderedFeatures([point.x, point.y], { layers: [LAYER.rotateArea] }).length
}

/** Resize cursors by the screen direction of the drag, mod 180 deg (y down): 0 ↔, 45 ⤡, 90 ↕, 135 ⤢ */
const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const
/** Within this many screen px of a corner the corner wins: its mark is 16 px */
const CORNER_PX = 10

/**
 * Cursor for resizing at a point: a double arrow at right angles to the nearest edge, or along the diagonal at a
 * corner. On screen, so that it follows the area angle, the map bearing and the pitch
 */
function resizeCursor(point: { x: number, y: number }) {
  // Corners bl, tl, tr, br (the starts of the side lines)
  const corners = mapbox.value.grid!.sideLines.geometry.coordinates.map(l => map.project(l[0] as [number, number]))
  const center = corners.reduce((c, p) => ({ x: c.x + p.x / 4, y: c.y + p.y / 4 }), { x: 0, y: 0 })
  let dir: { x: number, y: number } | undefined
  let best = Infinity
  corners.forEach((a, i) => {
    if (Math.hypot(point.x - a.x, point.y - a.y) < CORNER_PX) {
      dir = { x: a.x - center.x, y: a.y - center.y }
      best = -1
    }
    if (best < 0) return
    const b = corners[(i + 1) % 4]!
    const ex = b.x - a.x
    const ey = b.y - a.y
    const t = Math.min(1, Math.max(0, ((point.x - a.x) * ex + (point.y - a.y) * ey) / (ex * ex + ey * ey || 1)))
    const d = Math.hypot(point.x - a.x - t * ex, point.y - a.y - t * ey)
    if (d < best) {
      best = d
      dir = { x: -ey, y: ex }
    }
  })
  if (!dir) return 'move'
  const deg = ((Math.atan2(dir.y, dir.x) * 180 / Math.PI) % 180 + 180) % 180
  return RESIZE_CURSORS[Math.round(deg / 45) % 4]!
}

/**
 * The drags of the area frame on its hit layers (layers.ts): move on the center square, rotate on the rotate handle,
 * resize on the edge band. Once, on the first load: delegated listeners are kept by layer id over style changes
 */
export const bindFrameInteraction = (m: MapboxMap) => {
  map = m
  canvas = m.getCanvasContainer()
  // centerArea - move
  map.on('mouseenter', LAYER.centerArea, () => {
    canvas.style.cursor = 'move'
  })

  map.on('mouseleave', LAYER.centerArea, () => {
    canvas.style.cursor = ''
  })

  map.on('mousedown', LAYER.centerArea, (e) => {
    if (gridState === 'none') {
      e.preventDefault()
      canvas.style.cursor = 'grab'
      map.on('mousemove', onMove)
      map.once('mouseup', onUp)
      gridState = 'isMove'
    }
  })

  map.on('touchstart', LAYER.centerArea, (e) => {
    if (gridState === 'none') {
      if (e.points.length !== 1) { return }
      e.preventDefault()
      map.on('touchmove', onMove)
      onceTouchEnd(onUp)
      gridState = 'isMove'
    }
  })

  // rotateArea - rotate
  map.on('mouseenter', LAYER.rotateArea, () => {
    canvas.style.cursor = ROTATE_CURSOR
  })

  map.on('mouseleave', LAYER.rotateArea, () => {
    // The pointer leaves the small handle while dragging; keep the rotate cursor until the drag ends
    if (gridState === 'isRotate') return
    canvas.style.cursor = ''
  })

  map.on('mousedown', LAYER.rotateArea, (e) => {
    if (gridState === 'none') {
      e.preventDefault()
      onRotateStart(e)
      map.on('mousemove', onRotate)
      map.once('mouseup', onRotateEnd)
    }
  })

  map.on('touchstart', LAYER.rotateArea, (e) => {
    if (gridState === 'none') {
      if (e.points.length !== 1) { return }
      e.preventDefault()
      onRotateStart(e)
      map.on('touchmove', onRotate)
      onceTouchEnd(onRotateEnd)
    }
  })

  // sideLines - resize
  map.on('mouseenter', LAYER.sideLines, () => {
    map.setPaintProperty(LAYER.sideHighlight, 'line-opacity', 0.3)
  })

  // The cursor follows the edge under the pointer; it stays as it was while dragging, and the rotate handle keeps its own
  map.on('mousemove', LAYER.sideLines, (e) => {
    if (gridState !== 'none' || onRotateHandle(e.point)) return
    canvas.style.cursor = resizeCursor(e.point)
  })

  map.on('mouseleave', LAYER.sideLines, () => {
    map.setPaintProperty(LAYER.sideHighlight, 'line-opacity', 0)
    // The pointer runs ahead of the edge while dragging; keep the resize cursor until the drag ends
    if (gridState === 'isResize') return
    canvas.style.cursor = ''
  })

  map.on('mousedown', LAYER.sideLines, (e) => {
    if (gridState === 'none' && !onRotateHandle(e.point)) {
      e.preventDefault()
      onResizeStart(e)
      map.on('mousemove', onResize)
      map.once('mouseup', onResizeEnd)
    }
  })

  map.on('touchstart', LAYER.sideLines, (e) => {
    if (gridState === 'none' && !onRotateHandle(e.point)) {
      if (e.points.length !== 1) { return }
      e.preventDefault()
      onResizeStart(e)
      map.on('touchmove', onResize)
      onceTouchEnd(onResizeEnd)
    }
  })
}
