/**
 * Touch gestures of the preview, as on the Map tab (mapbox-gl's handlers: same thresholds and speeds):
 * - one finger: pan; tap: pick the place; tap and then drag up / down: zoom
 * - two fingers: pan, pinch to zoom and twist to rotate, all at once; both up or down together: tilt (3D)
 * - two-finger tap: zoom out (the double tap that zooms in arrives as a dblclick, see mouseGestures.ts)
 * Touch events instead of pointer events: one event carries all fingers, so that they are compared at the same moment.
 * Positions are CSS pixels in the canvas
 */
import { distance, type Point } from './mouseGestures'

/** Moves (px) up to which the view stays still under one or two fingers */
const PAN_TOLERANCE_PX = 3
/** A pinch zooms from this change on (zoom levels); a twist rotates once the fingers went this far around their circle (px) */
const ZOOM_THRESHOLD = 0.1
const ROTATE_THRESHOLD_PX = 25
/** Tilt: least move of each finger (px) to tell the direction, and how long one finger may move alone before (ms) */
const TILT_MOVE_PX = 2
const TILT_ALONE_MS = 100
/** A tap: longest time (ms) and move (px); a drag or a second tap follows within the same limits */
const TAP_MS = 500
const TAP_MOVE_PX = 30
/** Tap and drag: pixels per zoom level */
const DRAG_ZOOM_PX = 128

export interface TouchTransform {
  /** Where the fingers (their center) were and are: the place under them moves along */
  from: Point
  to: Point
  /** Zoom levels about that place */
  zoom: number
  /** Change of the bearing (rad) */
  turn: number
}

interface TouchHooks {
  /** Whether gestures are accepted now (a terrain is shown, no 2D <-> 3D switch under way) */
  ready: () => boolean
  /** Whether the view can tilt (3D) */
  canTilt: () => boolean
  /** Fingers were put down or lifted: they hold the place at p from now on */
  grab: (p: Point) => void
  transform: (t: TouchTransform) => void
  /** Both fingers moved up or down by dy (px) */
  tilt: (dy: number) => void
  /** Zoom by levels about the center of the view */
  zoomCenter: (levels: number) => void
  /** All fingers are up after a rotation */
  rotateEnd: () => void
  /** Two-finger tap at p */
  zoomOut: (p: Point) => void
  /** One-finger tap at p; a double tap arrives as two of them before its dblclick */
  tap: (p: Point) => void
  /** The last tap was the start of a tap and drag */
  tapUsed: () => void
}

/** Two fingers down: what the gesture is so far */
interface TwoFingers {
  start: [Point, Point]
  last: [Point, Point]
  minDistance: number
  zooming: boolean
  turning: boolean
  /** Undefined until the first moves tell whether it is a tilt */
  tilting?: boolean
  tiltFrom: [Point, Point]
  /** When one finger started to move alone */
  aloneSince?: number
}

export class TouchGestures {
  /** Fingers on the canvas at the last event, by identifier */
  private fingers = new Map<number, Point>()
  private pair?: TwoFingers
  /** Path of the center so far, until the pan starts */
  private panned = { x: 0, y: 0 }
  private panning = false
  private rotated = false
  /** The touch since the first finger came down, while it may still be a tap */
  private tap?: { at: Point, time: number, starts: Map<number, Point>, fingers: number }
  /** The last one-finger tap: a drag right after it zooms */
  private lastTap?: { at: Point, time: number }
  private dragZoom?: { y: number, active: boolean }

  constructor(private canvas: HTMLCanvasElement, private hooks: TouchHooks) {
    canvas.addEventListener('touchstart', this.onStart, { passive: true })
    canvas.addEventListener('touchmove', this.onMove, { passive: false })
    canvas.addEventListener('touchend', this.onEnd, { passive: true })
    canvas.addEventListener('touchcancel', this.reset, { passive: true })
  }

  private read(e: TouchEvent) {
    const r = this.canvas.getBoundingClientRect()
    return new Map(Array.from(e.targetTouches, t => [t.identifier, { x: t.clientX - r.left, y: t.clientY - r.top }]))
  }

  private onStart = (e: TouchEvent) => {
    if (!this.hooks.ready()) return this.reset()
    const before = this.fingers.size
    this.hold(this.read(e))
    const [first] = this.fingers.values()
    if (before === 0 && this.fingers.size === 1 && this.lastTap && e.timeStamp - this.lastTap.time < TAP_MS && distance(this.lastTap.at, first!) < TAP_MOVE_PX) {
      this.dragZoom = { y: first!.y, active: false }
    } else {
      this.dragZoom = undefined
    }
    this.lastTap = undefined
    if (before === 0) this.tap = { at: first!, time: e.timeStamp, starts: new Map(), fingers: 0 }
    if (this.tap) {
      for (const [id, p] of this.fingers) if (!this.tap.starts.has(id)) this.tap.starts.set(id, p)
      this.tap.fingers = this.tap.starts.size
      this.tap.at = center([...this.tap.starts.values()])
    }
  }

  /** The fingers on the canvas changed: go on from where they are */
  private hold(fingers: Map<number, Point>) {
    this.fingers = fingers
    this.panned = { x: 0, y: 0 }
    this.panning = false
    const points = [...fingers.values()]
    if (points.length) this.hooks.grab(center(points))
    if (points.length < 2) {
      this.pair = undefined
      return
    }
    const two: [Point, Point] = [points[0]!, points[1]!]
    const across = Math.abs(two[0].x - two[1].x) >= Math.abs(two[0].y - two[1].y)
    this.pair = {
      start: two,
      last: two,
      minDistance: distance(...two),
      zooming: false,
      turning: false,
      // Fingers one above the other do not tilt
      tilting: across && points.length === 2 && this.hooks.canTilt() ? undefined : false,
      tiltFrom: two,
    }
  }

  private onMove = (e: TouchEvent) => {
    if (!this.hooks.ready()) return this.reset()
    if (!this.fingers.size) return
    if (e.cancelable) e.preventDefault()
    const now = this.read(e)
    const before = [...this.fingers].filter(([id]) => now.has(id)).map(([, p]) => p)
    const points = [...this.fingers.keys()].filter(id => now.has(id)).map(id => now.get(id)!)
    if (!points.length) return
    if (this.tap && [...this.tap.starts].some(([id, p]) => now.has(id) && distance(now.get(id)!, p) > TAP_MOVE_PX)) this.tap = undefined

    if (this.dragZoom) {
      const dy = points[0]!.y - this.dragZoom.y
      if (!this.dragZoom.active && Math.abs(dy) < PAN_TOLERANCE_PX) return
      if (!this.dragZoom.active) this.hooks.tapUsed()
      this.dragZoom = { y: points[0]!.y, active: true }
      this.tap = undefined
      this.hooks.zoomCenter(dy / DRAG_ZOOM_PX)
      return
    }

    this.fingers = now
    const from = center(before)
    const to = center(points)
    const pair = this.pair
    let zoom = 0
    let turn = 0
    if (pair && points.length >= 2) {
      const two: [Point, Point] = [points[0]!, points[1]!]
      if (this.moveTilt(pair, two, e.timeStamp)) return
      zoom = this.moveZoom(pair, two)
      turn = this.moveTurn(pair, two)
      pair.last = two
    }
    if (!this.panning) {
      this.panned.x += to.x - from.x
      this.panned.y += to.y - from.y
      this.panning = Math.hypot(this.panned.x, this.panned.y) >= PAN_TOLERANCE_PX
    }
    if (!this.panning && !zoom && !turn) return
    this.hooks.transform({ from: this.panning ? from : to, to, zoom, turn })
  }

  /** Tilts when both fingers move up or down together from the start; true while it does (nothing else happens then) */
  private moveTilt(pair: TwoFingers, two: [Point, Point], time: number) {
    if (pair.tilting === false) return false
    const a = { x: two[0].x - pair.tiltFrom[0].x, y: two[0].y - pair.tiltFrom[0].y }
    const b = { x: two[1].x - pair.tiltFrom[1].x, y: two[1].y - pair.tiltFrom[1].y }
    if (pair.tilting === undefined) {
      const movedA = Math.hypot(a.x, a.y) >= TILT_MOVE_PX
      const movedB = Math.hypot(b.x, b.y) >= TILT_MOVE_PX
      if (!movedA && !movedB) return false
      if (!movedA || !movedB) {
        pair.aloneSince ??= time
        if (time - pair.aloneSince >= TILT_ALONE_MS) pair.tilting = false
        return false
      }
      pair.tilting = Math.abs(a.y) > Math.abs(a.x) && Math.abs(b.y) > Math.abs(b.x) && (a.y > 0) === (b.y > 0)
      if (!pair.tilting) return false
    }
    pair.tiltFrom = two
    this.tap = undefined
    this.hooks.tilt((a.y + b.y) / 2)
    return true
  }

  /** Zoom levels since the last move */
  private moveZoom(pair: TwoFingers, two: [Point, Point]) {
    const levels = (d: number) => Math.log2(Math.max(distance(...two), 1) / Math.max(d, 1))
    if (!pair.zooming && Math.abs(levels(distance(...pair.start))) < ZOOM_THRESHOLD) return 0
    pair.zooming = true
    this.tap = undefined
    return levels(distance(...pair.last))
  }

  /** Change of the bearing (rad) since the last move: the view turns along with the fingers */
  private moveTurn(pair: TwoFingers, two: [Point, Point]) {
    pair.minDistance = Math.min(pair.minDistance, distance(...two))
    // On the circle with the fingers as its diameter
    if (!pair.turning && Math.abs(angle(pair.start, two)) * pair.minDistance / 2 < ROTATE_THRESHOLD_PX) return 0
    pair.turning = true
    this.rotated = true
    this.tap = undefined
    return -angle(pair.last, two)
  }

  private onEnd = (e: TouchEvent) => {
    const left = this.read(e)
    if (!this.fingers.size) return
    const { panning } = this
    this.hold(left)
    if (left.size) return
    const { tap, rotated } = this
    this.reset()
    if (!this.hooks.ready()) return
    if (rotated) this.hooks.rotateEnd()
    if (!tap || e.timeStamp - tap.time > TAP_MS) return
    if (tap.fingers === 1) {
      this.lastTap = { at: tap.at, time: e.timeStamp }
      if (!panning) this.hooks.tap(tap.at)
    } else if (tap.fingers === 2) this.hooks.zoomOut(tap.at)
  }

  private reset = () => {
    this.fingers = new Map()
    this.pair = undefined
    this.panning = false
    this.rotated = false
    this.tap = undefined
    this.lastTap = undefined
    this.dragZoom = undefined
  }

  dispose() {
    this.reset()
    this.canvas.removeEventListener('touchstart', this.onStart)
    this.canvas.removeEventListener('touchmove', this.onMove)
    this.canvas.removeEventListener('touchend', this.onEnd)
    this.canvas.removeEventListener('touchcancel', this.reset)
  }
}

const center = (points: Point[]): Point => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
})

/** Angle (rad, clockwise on the screen) by which the line between two fingers turned */
const angle = (from: [Point, Point], to: [Point, Point]) => {
  const a = { x: from[1].x - from[0].x, y: from[1].y - from[0].y }
  const b = { x: to[1].x - to[0].x, y: to[1].y - to[0].y }
  return Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y)
}
