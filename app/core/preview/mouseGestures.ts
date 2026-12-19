/**
 * Mouse gestures of the preview that the Three.js controls do not have, or not the way the Map tab has them
 * (mapbox-gl's handlers: same buttons, keys and speeds):
 * - right drag, or Ctrl + left drag: rotate and tilt; let go close to north, the view snaps to north
 * - Shift + left drag: zoom to a rectangle (Escape cancels)
 * - double-click: zoom in there, with Shift zoom out
 * - click or right-click without moving: pick the place
 * Pan (left drag) and wheel stay with the controls; touch: touchGestures.ts, but a double tap arrives here. Positions are CSS pixels in the canvas
 */

/** Pointer moves (px) up to which a press is a click, not a drag */
const CLICK_TOLERANCE_PX = 3

export interface Point {
  x: number
  y: number
}

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

/** What a place was picked with; a tap is left */
export type PickButton = 'left' | 'right'

interface GestureHooks {
  /** Whether gestures are accepted now (a terrain is shown, no 2D <-> 3D switch under way) */
  ready: () => boolean
  /** The pointer moved by this much (px) while rotating */
  rotate: (dx: number, dy: number) => void
  rotateEnd: () => void
  /** A rectangle was drawn, from corner to corner */
  box: (a: Point, b: Point) => void
  /** Double-click: 1 in, -1 out */
  zoomAt: (p: Point, direction: 1 | -1) => void
  /** Click; a double-click arrives as two of them before zoomAt */
  click: (p: Point, button: PickButton) => void
}

type Gesture = 'rotate' | 'box'

export class MouseGestures {
  private drag?: { gesture: Gesture, id: number, start: Point, last: Point, moved: boolean }
  private boxElement?: HTMLDivElement
  /** A plain left press, while it may still be a click (the controls pan with it) */
  private press?: { id: number, start: Point }

  constructor(private canvas: HTMLCanvasElement, private container: HTMLElement, private hooks: GestureHooks) {
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.cancel)
    canvas.addEventListener('dblclick', this.onDoubleClick)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('blur', this.cancel)
  }

  /**
   * Starts a gesture if this press is one; false leaves the press to the controls. They capture the pointer in any case,
   * so the moves outside the canvas arrive too
   */
  start(e: PointerEvent): boolean {
    this.press = undefined
    if (e.pointerType === 'touch' || this.drag) return false
    const left = e.button === 0
    const gesture: Gesture | undefined = e.button === 2 || (left && e.ctrlKey) ? 'rotate' : left && e.shiftKey ? 'box' : undefined
    if (!gesture) {
      if (left && this.hooks.ready()) this.press = { id: e.pointerId, start: this.position(e) }
      return false
    }
    if (this.hooks.ready()) {
      const p = this.position(e)
      this.drag = { gesture, id: e.pointerId, start: p, last: p, moved: false }
    }
    return true
  }

  private position(e: MouseEvent): Point {
    const r = this.canvas.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  private onPointerMove = (e: PointerEvent) => {
    if (this.press && distance(this.position(e), this.press.start) >= CLICK_TOLERANCE_PX) this.press = undefined
    const d = this.drag
    if (!d || d.id !== e.pointerId) return
    if (!this.hooks.ready()) return this.cancel()
    const p = this.position(e)
    if (!d.moved && distance(p, d.start) < CLICK_TOLERANCE_PX) return
    d.moved = true
    if (d.gesture === 'rotate') this.hooks.rotate(p.x - d.last.x, p.y - d.last.y)
    else this.drawBox(d.start, p)
    d.last = p
  }

  private onPointerUp = (e: PointerEvent) => {
    const { drag: d, press } = this
    this.press = undefined
    if (press?.id === e.pointerId && e.button === 0 && this.hooks.ready()) this.hooks.click(press.start, 'left')
    if (!d || d.id !== e.pointerId) return
    this.cancel()
    if (!this.hooks.ready()) return
    if (d.gesture === 'rotate') {
      if (d.moved) this.hooks.rotateEnd()
      else this.hooks.click(d.start, 'right')
    } else if (d.moved) {
      this.hooks.box(d.start, d.last)
    }
  }

  private onDoubleClick = (e: MouseEvent) => {
    if (e.button === 0 && this.hooks.ready()) this.hooks.zoomAt(this.position(e), e.shiftKey ? -1 : 1)
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && this.drag?.gesture === 'box') this.cancel()
  }

  /** The rectangle as on the map (.mapboxgl-boxzoom) */
  private drawBox(a: Point, b: Point) {
    if (!this.boxElement) {
      this.boxElement = document.createElement('div')
      this.boxElement.style.cssText = 'position:absolute;top:0;left:0;box-sizing:border-box;background:#fff;border:2px dotted #202020;opacity:.5;pointer-events:none'
      this.container.appendChild(this.boxElement)
      this.canvas.style.cursor = 'crosshair'
    }
    const s = this.boxElement.style
    s.transform = `translate(${Math.min(a.x, b.x)}px,${Math.min(a.y, b.y)}px)`
    s.width = `${Math.abs(a.x - b.x)}px`
    s.height = `${Math.abs(a.y - b.y)}px`
  }

  private cancel = () => {
    this.press = undefined
    this.drag = undefined
    this.boxElement?.remove()
    this.boxElement = undefined
    this.canvas.style.cursor = ''
  }

  dispose() {
    this.cancel()
    this.canvas.removeEventListener('pointermove', this.onPointerMove)
    this.canvas.removeEventListener('pointerup', this.onPointerUp)
    this.canvas.removeEventListener('pointercancel', this.cancel)
    this.canvas.removeEventListener('dblclick', this.onDoubleClick)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('blur', this.cancel)
  }
}
