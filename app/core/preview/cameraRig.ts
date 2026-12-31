/**
 * Cameras and controls of the preview (ADR 0008): which mode is shown, the controls of the Map tab (left drag pan, wheel
 * zoom to cursor; rotate / tilt, rectangle and double-click zoom: mouseGestures.ts, touch: touchGestures.ts), the eased camera reset, the keyboard moves
 * and the eased 2D <-> 3D switch. Positions are in scene units (km); the plane spans `plane`
 */
import { MOUSE, OrthographicCamera, PerspectiveCamera, Spherical, Vector3 } from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'
import { MouseGestures, type PickButton, type Point } from './mouseGestures'
import { TouchGestures, type TouchTransform } from './touchGestures'
import type { RasterSize } from '~/types/grid'
import type { CameraState, ViewMode } from '~/types/preview'

/** Duration of the eased camera reset (ms) */
const CAMERA_EASE_MS = 600
/**
 * Keyboard moves on the focused view (like the Map tab, mapbox-gl's keyboard handler): arrow keys pan by KEY_PAN_PX
 * screen pixels, + / - zoom in / out by KEY_ZOOM_FACTOR about the place at the center (with Shift by two levels),
 * Shift + Left / Right rotates by KEY_ROTATE_DEG (2D and 3D) and in 3D Shift + Up / Down tilts by KEY_TILT_DEG (user
 * decisions 2026-12-09). Each move eases over KEY_EASE_MS; repeated keys add up
 */
const KEY_PAN_PX = 100
const KEY_ROTATE_DEG = 15
const KEY_TILT_DEG = 10
/** One zoom level, as on the map */
const KEY_ZOOM_FACTOR = 2
/**
 * Key codes of + and - as in mapbox-gl's keyboard handler: they name the key and not the character, so the same keys
 * zoom as on the map on every layout (on a Japanese keyboard + is the semicolon key, and = is on the minus key)
 */
const ZOOM_IN_KEYS = [61, 107, 171, 187]
const ZOOM_OUT_KEYS = [109, 173, 189]
const KEY_EASE_MS = 300
/** Mouse rotation and tilt (degrees per pixel), and the bearing (degrees) from which it snaps to north: as on the map */
const DRAG_ROTATE_DEG = 0.8
const DRAG_TILT_DEG = 0.5
const NORTH_SNAP_DEG = 7
/** Double-click zoom: one zoom level, as on the map */
const CLICK_ZOOM_FACTOR = 2
/** Steps of the search for the terrain under a screen position in 3D */
const PICK_STEPS = 1500
/**
 * 2D <-> 3D switch (user decision 2026-12-09): the 3D camera turns between straight down and its tilt while the
 * relief rises from flat, over SWITCH_MS. Straight down and flat, the perspective view of the plane matches the 2D
 * view, so 2D takes over (or hands over) without a jump
 */
const SWITCH_MS = 300
/** Polar angle (rad) of "straight down": not 0, so that the camera keeps its bearing */
const TOP_PHI = 1e-3

/** What a 2D camera move ends at: center (km, y north), zoom, bearing (rad) */
interface View2d {
  x: number
  y: number
  zoom: number
  bearing: number
}

/** What a 3D camera move ends at */
interface View3d {
  target: Vector3
  orbit: Spherical
}

interface CameraRigHooks {
  /** Draw on the next frame */
  requestRender: () => void
  /** Relief of the 3D scene during a switch: 1 normal, 0 flat */
  setDisplace: (value: number) => void
  /** Whether a terrain is shown (no switch animation and no keyboard moves before) */
  hasContent: () => boolean
  /** Height of the 3D relief (km, with the exaggeration) at a position of the plane (km, y north); 0 outside the plane */
  reliefAt: (x: number, y: number) => number
  /** A click, right-click or tap on the view (CSS pixels in the container) */
  pick: (p: Point, button: PickButton) => void
  /** The last click or tap was part of a double-click or of a tap and drag, which zoom */
  unpick: () => void
}

export class CameraRig {
  mode: ViewMode = '3d'
  readonly camera2d = new OrthographicCamera(-1, 1, 1, -1, -1000, 1000)
  readonly camera3d = new PerspectiveCamera(45, 1, 0.01, 1000)
  /** Width and height of the plane (km) */
  plane: RasterSize = { width: 1, height: 1 }
  private controls2d: MapControls
  private controls3d: MapControls
  private gestures: MouseGestures
  private touches: TouchGestures
  /** Height (km) of the place in 3D that the fingers hold */
  private grabHeight = 0
  /** Frame of the eased camera move (reset or keyboard), 0 when none */
  private cameraFrame = 0
  /** Where the keyboard move under way ends, so that a key pressed during it adds to it */
  private keyGoal2d?: View2d
  private keyGoal3d?: View3d
  /** A 2D <-> 3D switch under way: sets its end state at once */
  private finishSwitch?: () => void

  constructor(private canvas: HTMLCanvasElement, private container: HTMLElement, private hooks: CameraRigHooks) {
    // Focusable for the keyboard moves; a click on the view focuses it too
    canvas.tabIndex = 0
    canvas.setAttribute('role', 'application')
    canvas.setAttribute('aria-label', 'Terrain preview. Arrow keys move the view, the plus and minus keys zoom, and Shift with the left and right arrow keys rotates it; in 3D, Shift with the up and down arrow keys tilts it.')
    canvas.addEventListener('keydown', this.onKeyDown)
    canvas.addEventListener('pointerdown', this.onPointerDown)

    const ready = () => hooks.hasContent() && !this.finishSwitch
    this.touches = new TouchGestures(canvas, {
      ready,
      canTilt: () => this.mode === '3d',
      grab: this.grab,
      transform: this.transformBy,
      tilt: dy => this.rotateBy(0, dy),
      zoomCenter: (levels) => {
        const c = { x: this.container.clientWidth / 2, y: this.container.clientHeight / 2 }
        this.transformBy({ from: c, to: c, zoom: levels, turn: 0 })
      },
      rotateEnd: this.snapToNorth,
      zoomOut: p => this.zoomAt(p, -1),
      tap: p => hooks.pick(p, 'left'),
      tapUsed: hooks.unpick,
    })
    this.gestures = new MouseGestures(canvas, container, {
      ready,
      rotate: this.rotateBy,
      rotateEnd: this.snapToNorth,
      box: this.zoomToBox,
      zoomAt: (p, direction) => {
        hooks.unpick()
        this.zoomAt(p, direction)
      },
      click: hooks.pick,
    })

    this.controls2d = new MapControls(this.camera2d, canvas)
    this.controls2d.enableRotate = false
    this.controls2d.screenSpacePanning = true
    this.controls2d.zoomToCursor = true
    this.controls2d.enabled = false
    this.controls2d.addEventListener('change', hooks.requestRender)
    this.controls2d.addEventListener('start', this.stopCameraAnimation)

    this.controls3d = new MapControls(this.camera3d, canvas)
    for (const controls of [this.controls2d, this.controls3d]) controls.touches = { ONE: null, TWO: null }
    this.controls3d.zoomToCursor = true
    this.controls3d.maxPolarAngle = Math.PI / 2 - 0.05
    this.controls3d.addEventListener('change', hooks.requestRender)
    this.controls3d.addEventListener('start', this.stopCameraAnimation)
  }

  /** The camera of the mode shown */
  get camera() {
    return this.mode === '2d' ? this.camera2d : this.camera3d
  }

  /** Both cameras as they are now (?preview_dev=true) */
  get state(): CameraState {
    const deg = 180 / Math.PI
    const { position, zoom } = this.camera2d
    const { target } = this.controls3d
    const orbit = this.orbit3d()
    return {
      mode: this.mode,
      camera2d: { x: position.x, y: position.y, zoom, bearing: this.bearing2d() * deg },
      camera3d: { x: target.x, y: -target.z, height: target.y, distance: orbit.radius, bearing: wrapAngle(-orbit.theta) * deg, tilt: orbit.phi * deg },
    }
  }

  /** Put both cameras back to a state, at once */
  restore({ mode, camera2d: c2, camera3d: c3 }: CameraState) {
    this.stopCameraAnimation()
    const rad = Math.PI / 180
    this.mode = mode
    this.controls2d.enabled = mode === '2d'
    this.controls3d.enabled = mode === '3d'
    this.hooks.setDisplace(1)
    this.camera2d.position.set(c2.x, c2.y, 10)
    this.controls2d.target.set(c2.x, c2.y, 0)
    this.setBearing2d(c2.bearing * rad)
    this.camera2d.zoom = c2.zoom
    this.controls3d.target.set(c3.x, c3.height, -c3.y)
    this.camera3d.position.setFromSpherical(new Spherical(c3.distance, c3.tilt * rad, -c3.bearing * rad)).add(this.controls3d.target)
    this.resize()
    this.controls2d.update()
    this.controls3d.update()
  }

  /** Length on the plane (km) of a CSS pixel at the center of the view */
  get kmPerPixel() {
    const c = this.camera2d
    const height = this.mode === '2d' ? (c.top - c.bottom) / c.zoom : 2 * this.orbit3d().radius * Math.tan(this.camera3d.fov * Math.PI / 360)
    return height / Math.max(this.container.clientHeight, 1)
  }

  /** Projections for the container size (CSS pixels) */
  resize() {
    const w = Math.max(this.container.clientWidth, 1)
    const h = Math.max(this.container.clientHeight, 1)
    const aspect = w / h
    // The whole plane fits, with a small margin
    const half = Math.max(this.plane.height, this.plane.width / aspect) / 2 * 1.05
    this.camera2d.left = -half * aspect
    this.camera2d.right = half * aspect
    this.camera2d.top = half
    this.camera2d.bottom = -half
    this.camera2d.updateProjectionMatrix()
    this.camera3d.aspect = aspect
    this.camera3d.updateProjectionMatrix()
    this.hooks.requestRender()
  }

  /** 2D only: plane coordinates (km, y north) <-> CSS pixels in the container; undefined while 3D is shown */
  planeToScreen(x: number, y: number): { x: number, y: number } | undefined {
    // Not while 3D is shown or turning into 2D: the overlay appears once 2D shows
    if (this.mode !== '2d') return undefined
    const p = new Vector3(x, y, 0).project(this.camera2d)
    return { x: (p.x + 1) / 2 * this.container.clientWidth, y: (1 - p.y) / 2 * this.container.clientHeight }
  }

  screenToPlane(px: number, py: number): { x: number, y: number } | undefined {
    if (this.mode !== '2d') return undefined
    const p = new Vector3(px / this.container.clientWidth * 2 - 1, 1 - py / this.container.clientHeight * 2, 0).unproject(this.camera2d)
    return { x: p.x, y: p.y }
  }

  /**
   * Switch between 2D and 3D, eased (SWITCH_MS); the view keeps its center, scale and bearing (user decisions
   * 2026-12-09). Without a terrain, or to the mode already shown, at once
   */
  setMode(mode: ViewMode) {
    this.stopCameraAnimation() // ends a switch under way
    if (mode !== this.mode && this.hooks.hasContent()) {
      if (mode === '3d') this.switchTo3d()
      else this.switchTo2d()
      return
    }
    this.mode = mode
    this.controls2d.enabled = mode === '2d'
    this.controls3d.enabled = mode === '3d'
    this.hooks.requestRender()
  }

  /**
   * 2D -> 3D: the 3D camera starts straight down over the 2D center, at the distance that shows the 2D visible height
   * and at the 2D bearing, with the relief flat; it turns to its last tilt while the relief rises
   */
  private switchTo3d() {
    const c2 = this.camera2d
    const c3 = this.camera3d
    const controls = this.controls3d
    const height = (c2.top - c2.bottom) / c2.zoom
    const target = new Vector3(c2.position.x, 0, -c2.position.y) // plane y (north) -> world -z
    const last = new Spherical().setFromVector3(c3.position.clone().sub(controls.target))
    const radius = Math.min(Math.max(height / (2 * Math.tan(c3.fov * Math.PI / 360)), controls.minDistance), controls.maxDistance)
    const theta = -this.bearing2d()
    // The last tilt, unless the camera was left straight down
    const tilt = last.phi > 0.05 ? last.phi : 50 * Math.PI / 180
    controls.target.copy(target)
    const orbit = new Spherical()
    const step = (t: number) => {
      orbit.set(radius, TOP_PHI + (tilt - TOP_PHI) * t, theta)
      c3.position.setFromSpherical(orbit).add(target)
      controls.update()
      this.hooks.setDisplace(t)
    }
    this.mode = '3d'
    this.controls2d.enabled = false
    this.controls3d.enabled = false
    step(0)
    this.startSwitch(step, () => {
      this.controls3d.enabled = true
    })
  }

  /**
   * 3D -> 2D: the 3D camera turns straight down (keeping its target, distance and bearing) while the relief flattens;
   * then 2D shows the same view, and the 3D camera gets its tilt back for the next switch
   */
  private switchTo2d() {
    const c2 = this.camera2d
    const c3 = this.camera3d
    const controls = this.controls3d
    const target = controls.target.clone()
    const from = new Spherical().setFromVector3(c3.position.clone().sub(target))
    const orbit = new Spherical()
    const step = (t: number) => {
      orbit.set(from.radius, from.phi + (TOP_PHI - from.phi) * t, from.theta)
      c3.position.setFromSpherical(orbit).add(target)
      controls.update()
      this.hooks.setDisplace(1 - t)
    }
    this.controls3d.enabled = false
    this.startSwitch(step, () => {
      c2.position.set(target.x, -target.z, 10)
      this.controls2d.target.set(target.x, -target.z, 0)
      this.setBearing2d(-from.theta)
      c2.zoom = (c2.top - c2.bottom) / (2 * from.radius * Math.tan(c3.fov * Math.PI / 360))
      c2.updateProjectionMatrix()
      this.controls2d.update()
      c3.position.setFromSpherical(from).add(target)
      controls.update()
      this.hooks.setDisplace(1)
      this.mode = '2d'
      this.controls2d.enabled = true
    })
  }

  /** Runs a switch: step(t) eased over SWITCH_MS, then end(); stopCameraAnimation() jumps to the end */
  private startSwitch(step: (t: number) => void, end: () => void) {
    const finish = () => {
      this.finishSwitch = undefined
      step(1)
      end()
      this.hooks.requestRender()
    }
    this.finishSwitch = finish
    this.animateCamera(step, SWITCH_MS, false, finish)
  }

  /**
   * Back to the default camera: 2D top-down, 3D from the south at 50 deg tilt. animate: the camera of the current mode
   * eases there (the reset button, user decision 2026-12-07); the other mode's camera jumps. Any drag or wheel during
   * the move stops it where it is
   */
  resetCamera(animate = false) {
    this.stopCameraAnimation()
    const s = Math.max(this.plane.width, this.plane.height)
    this.camera3d.near = s / 1000
    this.camera3d.far = s * 20
    this.controls3d.minDistance = s / 200
    this.controls3d.maxDistance = s * 5
    const tilt = 50 * Math.PI / 180
    const dist = s * 1.3
    const home3d = new Vector3(0, dist * Math.cos(tilt), dist * Math.sin(tilt))
    if (!animate) {
      this.camera2d.position.set(0, 0, 10)
      this.camera2d.up.set(0, 1, 0)
      this.camera2d.zoom = 1
      this.controls2d.target.set(0, 0, 0)
      this.camera3d.position.copy(home3d)
      this.controls3d.target.set(0, 0, 0)
      this.resize()
      this.controls2d.update()
      this.controls3d.update()
      return
    }
    if (this.mode === '2d') {
      this.camera3d.position.copy(home3d)
      this.controls3d.target.set(0, 0, 0)
      this.controls3d.update()
      const from = { x: this.camera2d.position.x, y: this.camera2d.position.y, zoom: this.camera2d.zoom, bearing: this.bearing2d() }
      // Back to north-up the shorter way round
      const dBearing = -wrapAngle(from.bearing)
      this.animateCamera((t) => {
        const x = from.x * (1 - t)
        const y = from.y * (1 - t)
        this.camera2d.position.set(x, y, 10)
        this.controls2d.target.set(x, y, 0)
        this.setBearing2d(from.bearing + dBearing * t)
        // Zoom eased in log space, so zooming out from far in does not rush at the start
        this.camera2d.zoom = Math.exp(Math.log(from.zoom) * (1 - t))
        this.camera2d.updateProjectionMatrix()
        this.controls2d.update()
      })
    } else {
      this.camera2d.position.set(0, 0, 10)
      this.camera2d.up.set(0, 1, 0)
      this.camera2d.zoom = 1
      this.controls2d.target.set(0, 0, 0)
      this.camera2d.updateProjectionMatrix()
      this.controls2d.update()
      // Orbit around the moving target: the target slides home, the camera's angles and distance ease to the default
      const fromTarget = this.controls3d.target.clone()
      const fromOrbit = new Spherical().setFromVector3(this.camera3d.position.clone().sub(fromTarget))
      const toOrbit = new Spherical().setFromVector3(home3d)
      // The shorter way round
      const dTheta = wrapAngle(toOrbit.theta - fromOrbit.theta)
      const orbit = new Spherical()
      this.animateCamera((t) => {
        this.controls3d.target.copy(fromTarget).multiplyScalar(1 - t)
        orbit.set(
          Math.exp(Math.log(fromOrbit.radius) * (1 - t) + Math.log(toOrbit.radius) * t),
          fromOrbit.phi + (toOrbit.phi - fromOrbit.phi) * t,
          fromOrbit.theta + dTheta * t,
        )
        this.camera3d.position.setFromSpherical(orbit).add(this.controls3d.target)
        this.controls3d.update()
      })
    }
  }

  /**
   * Eased camera move: step(t) with t eased 0..1 over ms. The reset eases in and out; the keyboard moves ease out
   * (they start at once, like the map)
   */
  private animateCamera(step: (t: number) => void, ms = CAMERA_EASE_MS, easeOut = false, done?: () => void) {
    const start = performance.now()
    const tick = (now: number) => {
      // The frame time can be a little before start: never step backwards
      const u = Math.min(Math.max((now - start) / ms, 0), 1)
      // Cubic ease-out, or ease in-out
      step(easeOut ? 1 - (1 - u) ** 3 : u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2)
      this.hooks.requestRender()
      if (u < 1) {
        this.cameraFrame = requestAnimationFrame(tick)
      } else {
        this.cameraFrame = 0
        this.keyGoal2d = undefined
        this.keyGoal3d = undefined
        done?.()
      }
    }
    this.cameraFrame = requestAnimationFrame(tick)
  }

  stopCameraAnimation = () => {
    if (this.cameraFrame) cancelAnimationFrame(this.cameraFrame)
    this.cameraFrame = 0
    this.keyGoal2d = undefined
    this.keyGoal3d = undefined
    this.finishSwitch?.()
  }

  // Runs before the pointerdown listeners of the controls (added first)
  private onPointerDown = (e: PointerEvent) => {
    // Focused by a click: no focus ring (it shows when the view is reached with Tab)
    this.canvas.focus({ preventScroll: true, focusVisible: false })
    const gesture = this.gestures.start(e)
    if (gesture) this.stopCameraAnimation()
    for (const controls of [this.controls2d, this.controls3d]) {
      // With Cmd the controls swap pan and rotate; on the map it pans all the same
      controls.mouseButtons.LEFT = gesture ? null : e.metaKey ? MOUSE.ROTATE : MOUSE.PAN
      controls.mouseButtons.RIGHT = null
    }
  }

  /** Mouse rotation about the center: to the right the bearing goes up; in 3D down tilts towards straight down */
  private rotateBy = (dx: number, dy: number) => {
    this.stopCameraAnimation()
    this.turnBy(dx * DRAG_ROTATE_DEG * Math.PI / 180, dy * DRAG_TILT_DEG * Math.PI / 180)
    this.hooks.requestRender()
  }

  /** Turn the bearing and, in 3D, tilt towards straight down (rad) */
  private turnBy(turn: number, tilt: number) {
    if (this.mode === '2d') {
      this.setBearing2d(this.bearing2d() + turn)
      this.controls2d.update()
    } else {
      const controls = this.controls3d
      const orbit = this.orbit3d()
      orbit.theta -= turn
      orbit.phi = Math.min(Math.max(orbit.phi - tilt, controls.minPolarAngle + 1e-3), controls.maxPolarAngle)
      this.camera3d.position.setFromSpherical(orbit).add(controls.target)
      controls.update()
    }
  }

  /** Fingers were put down or lifted: they hold the place at p */
  private grab = (p: Point) => {
    this.stopCameraAnimation()
    if (this.mode === '3d') this.grabHeight = this.pick3d(p.x, p.y)?.y ?? 0
  }

  /**
   * Touch: turn about the center of the view, then zoom and pan so that the place that was under the fingers is under
   * them again
   */
  private transformBy = ({ from, to, zoom, turn }: TouchTransform) => {
    this.stopCameraAnimation()
    if (turn) this.turnBy(turn, 0)
    if (this.mode === '2d') this.transform2d(from, to, 2 ** zoom)
    else this.transform3d(from, to, 2 ** zoom)
    this.hooks.requestRender()
  }

  private transform2d(from: Point, to: Point, factor: number) {
    const c = this.camera2d
    c.updateMatrixWorld()
    const place = this.screenToPlane(from.x, from.y)
    c.zoom *= factor
    c.updateProjectionMatrix()
    const now = this.screenToPlane(to.x, to.y)
    if (!place || !now) return
    c.position.x += place.x - now.x
    c.position.y += place.y - now.y
    this.controls2d.target.set(c.position.x, c.position.y, 0)
    this.controls2d.update()
  }

  private transform3d(from: Point, to: Point, factor: number) {
    const c = this.camera3d
    const controls = this.controls3d
    c.updateMatrixWorld()
    const ground = (p: Point) => {
      const ray = this.ray3d(p.x, p.y)
      const t = (this.grabHeight - c.position.y) / ray.y
      return t > 0 && t < controls.maxDistance ? ray.multiplyScalar(t).add(c.position) : undefined
    }
    const place = ground(from)
    const now = ground(to)
    const move = new Vector3()
    if (place && now) {
      move.subVectors(place, now)
    } else {
      // Towards the horizon there is no place to hold: the scale at the center, along the ground
      const orbit = this.orbit3d()
      const perPx = 2 * orbit.radius * Math.tan(c.fov * Math.PI / 360) / Math.max(this.container.clientHeight, 1)
      const dx = (from.x - to.x) * perPx
      const dz = (from.y - to.y) * perPx
      move.set(dx * Math.cos(orbit.theta) + dz * Math.sin(orbit.theta), 0, dz * Math.cos(orbit.theta) - dx * Math.sin(orbit.theta))
    }
    const about = now ?? controls.target
    const position = about.clone().add(c.position.clone().sub(about).divideScalar(factor))
    const zoomed = this.viewFrom(position)
    // At the closest and the farthest the zoom stops, the pan goes on
    const within = zoomed.orbit.radius >= controls.minDistance && zoomed.orbit.radius <= controls.maxDistance
    const goal = within ? zoomed : this.viewFrom(c.position)
    controls.target.copy(goal.target).add(move)
    c.position.setFromSpherical(goal.orbit).add(controls.target)
    controls.update()
  }

  /** The 3D camera around its target */
  private orbit3d() {
    return new Spherical().setFromVector3(this.camera3d.position.clone().sub(this.controls3d.target))
  }

  private snapToNorth = () => {
    const bearing = wrapAngle(this.mode === '2d' ? this.bearing2d() : -this.orbit3d().theta)
    if (bearing === 0 || Math.abs(bearing) >= NORTH_SNAP_DEG * Math.PI / 180) return
    if (this.mode === '2d') {
      const { x, y } = this.camera2d.position
      this.easeTo2d({ x, y, zoom: this.camera2d.zoom, bearing: 0 }, KEY_EASE_MS)
    } else {
      const orbit = this.orbit3d()
      orbit.theta = 0
      this.easeTo3d({ target: this.controls3d.target.clone(), orbit }, KEY_EASE_MS)
    }
  }

  /** Zoom so that the rectangle (CSS pixels) fills the view, at the same bearing and tilt */
  private zoomToBox = (a: Point, b: Point) => {
    const w = Math.max(this.container.clientWidth, 1)
    const h = Math.max(this.container.clientHeight, 1)
    const factor = Math.min(w / Math.max(Math.abs(a.x - b.x), 1), h / Math.max(Math.abs(a.y - b.y), 1))
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    this.stopCameraAnimation()
    if (this.mode === '2d') {
      const p = this.screenToPlane(center.x, center.y)
      if (!p) return
      const c = this.camera2d
      // No closer than the 3D camera goes, so that a tiny rectangle does not end in a single sample
      const closest = (c.top - c.bottom) / (2 * this.controls3d.minDistance * Math.tan(this.camera3d.fov * Math.PI / 360))
      const zoom = Math.max(Math.min(c.zoom * factor, closest), c.zoom)
      this.easeTo2d({ ...p, zoom, bearing: this.bearing2d() }, CAMERA_EASE_MS)
    } else {
      const p = this.pick3d(center.x, center.y)
      if (!p) return
      // The scale at the picked place: its distance along the view direction
      const view = this.camera3d.getWorldDirection(new Vector3())
      this.easeTo3dCamera(p.clone().addScaledVector(view, -p.clone().sub(this.camera3d.position).dot(view) / factor), CAMERA_EASE_MS)
    }
  }

  /** Zoom by one level with the place at the screen position (CSS pixels) staying where it is */
  private zoomAt = (at: Point, direction: 1 | -1) => {
    const factor = CLICK_ZOOM_FACTOR ** direction
    this.stopCameraAnimation()
    if (this.mode === '2d') {
      const p = this.screenToPlane(at.x, at.y)
      if (!p) return
      const c = this.camera2d
      this.easeTo2d({ x: p.x + (c.position.x - p.x) / factor, y: p.y + (c.position.y - p.y) / factor, zoom: c.zoom * factor, bearing: this.bearing2d() }, KEY_EASE_MS)
    } else {
      const p = this.pick3d(at.x, at.y)
      if (p) this.easeTo3dCamera(p.clone().add(this.camera3d.position.clone().sub(p).divideScalar(factor)), KEY_EASE_MS)
    }
  }

  /** The place of the plane (km, y north) shown at a screen position, 2D and 3D; undefined in the sky */
  placeAt(px: number, py: number): Point | undefined {
    if (this.mode === '2d') return this.screenToPlane(px, py)
    const p = this.pick3d(px, py)
    return p && { x: p.x, y: -p.z }
  }

  /** Where a place of the plane at a height of the relief (km; no matter in 2D) is on the screen; undefined behind the camera */
  placeToScreen(x: number, y: number, height: number): Point | undefined {
    if (this.mode === '2d') return this.planeToScreen(x, y)
    this.camera3d.updateMatrixWorld()
    const p = new Vector3(x, height, -y).applyMatrix4(this.camera3d.matrixWorldInverse)
    if (p.z > -this.camera3d.near) return undefined
    p.applyMatrix4(this.camera3d.projectionMatrix)
    return { x: (p.x + 1) / 2 * this.container.clientWidth, y: (1 - p.y) / 2 * this.container.clientHeight }
  }

  /**
   * 3D: lift the camera out of the ground (called before each frame). From below, the ground is not drawn and the water
   * would hang there as a sheet. Not while switching, when the relief is not at its full height
   */
  keepAboveGround() {
    if (this.mode !== '3d' || this.finishSwitch) return
    const c = this.camera3d
    // What is closer than the near plane is cut off
    const lowest = this.hooks.reliefAt(c.position.x, -c.position.z) + 2 * c.near
    if (c.position.y >= lowest) return
    c.position.y = lowest
    this.controls3d.update()
  }

  /** 3D: direction from the camera through a screen position (CSS pixels) */
  private ray3d(px: number, py: number) {
    return new Vector3(px / this.container.clientWidth * 2 - 1, 1 - py / this.container.clientHeight * 2, 0.5).unproject(this.camera3d).sub(this.camera3d.position).normalize()
  }

  /** 3D: the place on the relief (or on the ground plane around it) at a screen position; undefined in the sky */
  private pick3d(px: number, py: number): Vector3 | undefined {
    this.camera3d.updateMatrixWorld() // the camera may have moved since the last frame
    return this.pickAlong(this.camera3d.position, this.ray3d(px, py))
  }

  /** The place on the relief (or on the ground plane around it) from a position along a direction; undefined in the sky */
  private pickAlong(from: Vector3, ray: Vector3): Vector3 | undefined {
    const ground = ray.y < 0 ? -from.y / ray.y : Infinity
    const reach = from.length() + Math.max(this.plane.width, this.plane.height)
    const end = Math.min(ground, reach)
    const p = new Vector3()
    // How far the ray is above the relief at distance t
    const above = (t: number) => {
      p.copy(from).addScaledVector(ray, t)
      return p.y - this.hooks.reliefAt(p.x, -p.z)
    }
    let last = 0
    for (let k = 1; k <= PICK_STEPS; k++) {
      const t = end * k / PICK_STEPS
      if (above(t) <= 0) {
        let lo = last
        let hi = t
        for (let i = 0; i < 12; i++) {
          const mid = (lo + hi) / 2
          if (above(mid) <= 0) hi = mid
          else lo = mid
        }
        above(hi)
        return p
      }
      last = t
    }
    if (ground > reach) return undefined
    above(ground)
    return p
  }

  /** Ease the 3D camera to a position, at the same bearing and tilt */
  private easeTo3dCamera(position: Vector3, ms: number) {
    const controls = this.controls3d
    const goal = this.viewFrom(position)
    goal.orbit.radius = Math.min(Math.max(goal.orbit.radius, controls.minDistance), controls.maxDistance)
    this.easeTo3d(goal, ms)
  }

  /**
   * The 3D view from a position at the current bearing and tilt. The target stays on the ground plane (height 0), as
   * everywhere else: where the view direction from the position meets it
   */
  private viewFrom(position: Vector3): View3d {
    const orbit = this.orbit3d()
    const view = new Vector3().setFromSpherical(orbit).normalize().negate()
    const radius = position.y / -view.y
    const target = position.clone().addScaledVector(view, radius).setY(0)
    orbit.radius = radius
    return { target, orbit }
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !this.hooks.hasContent()) return
    const direction = ZOOM_IN_KEYS.includes(e.keyCode) ? 1 : ZOOM_OUT_KEYS.includes(e.keyCode) ? -1 : 0
    // Not while switching between 2D and 3D (the keys would act on the mode being left)
    if (this.finishSwitch) {
      if (e.key.startsWith('Arrow') || direction) e.preventDefault()
      return
    }
    const zoom = direction * (e.shiftKey ? 2 : 1)
    const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    const dy = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0
    if (zoom) {
      e.preventDefault()
      if (this.mode === '2d') this.keyMove2d(0, 0, false, zoom)
      else this.keyMove3d(0, 0, false, zoom)
      return
    }
    if (!dx && !dy) return
    // 2D cannot tilt (it is seen from straight above)
    if (this.mode === '2d' && e.shiftKey && !dx) return
    e.preventDefault()
    if (this.mode === '2d') this.keyMove2d(dx, dy, e.shiftKey, 0)
    else this.keyMove3d(dx, dy, e.shiftKey, 0)
  }

  /** 2D rotation: the bearing (rad, clockwise from north) at the top of the screen */
  private bearing2d() {
    return Math.atan2(this.camera2d.up.x, this.camera2d.up.y)
  }

  private setBearing2d(bearing: number) {
    this.camera2d.up.set(Math.sin(bearing), Math.cos(bearing), 0)
  }

  /**
   * 2D: pan in the screen's directions (Up = towards the top of the screen), or with Shift rotate (Left / Right, the
   * bearing goes down / up as in 3D); zoom about the center
   */
  private keyMove2d(dx: number, dy: number, shift: boolean, zoom: number) {
    const c = this.camera2d
    const from = { x: c.position.x, y: c.position.y, zoom: c.zoom, bearing: this.bearing2d() }
    const base = this.keyGoal2d ?? from
    const goal = { ...base, zoom: base.zoom * KEY_ZOOM_FACTOR ** zoom }
    if (shift) {
      goal.bearing += dx * KEY_ROTATE_DEG * Math.PI / 180
    } else {
      const px = KEY_PAN_PX * (c.top - c.bottom) / base.zoom / Math.max(this.container.clientHeight, 1)
      const sin = Math.sin(base.bearing)
      const cos = Math.cos(base.bearing)
      // Screen up = (sin, cos), screen right = (cos, −sin) in the plane (x east, y north)
      goal.x += (dx * cos + dy * sin) * px
      goal.y += (dy * cos - dx * sin) * px
    }
    this.stopCameraAnimation()
    this.keyGoal2d = goal
    this.easeTo2d(goal, KEY_EASE_MS)
  }

  /** Ease the 2D camera to a center, zoom and bearing (the shorter way round); it starts at once */
  private easeTo2d(goal: View2d, ms: number) {
    const c = this.camera2d
    const from = { x: c.position.x, y: c.position.y, zoom: c.zoom, bearing: this.bearing2d() }
    const dBearing = wrapAngle(goal.bearing - from.bearing)
    this.animateCamera((t) => {
      const x = from.x + (goal.x - from.x) * t
      const y = from.y + (goal.y - from.y) * t
      c.position.set(x, y, 10)
      this.controls2d.target.set(x, y, 0)
      this.setBearing2d(from.bearing + dBearing * t)
      // Zoom eased in log space, like the reset
      c.zoom = Math.exp(Math.log(from.zoom) + (Math.log(goal.zoom) - Math.log(from.zoom)) * t)
      c.updateProjectionMatrix()
      this.controls2d.update()
    }, ms, true)
  }

  /**
   * 3D: pan along the ground in the camera's heading (Up = forward), or with Shift rotate (Left / Right, the bearing
   * goes down / up as on the map) and tilt (Up = towards the horizon); zoom about the place on the relief
   * at the center of the view, within the distance limits
   */
  private keyMove3d(dx: number, dy: number, shift: boolean, zoom: number) {
    const c = this.camera3d
    const controls = this.controls3d
    const fromTarget = controls.target.clone()
    const fromOrbit = this.orbit3d()
    const base = this.keyGoal3d ?? { target: fromTarget, orbit: fromOrbit }
    const goal = { target: base.target.clone(), orbit: base.orbit.clone() }
    if (zoom) {
      // The target is at height 0, under the place seen: only the distance to that place is scaled. The place stays at
      // the center, as it is on the line to the target
      const { radius } = goal.orbit
      const position = new Vector3().setFromSpherical(goal.orbit).add(goal.target)
      const place = this.pickAlong(position, goal.target.clone().sub(position).normalize())
      const beyond = place ? place.distanceTo(goal.target) : 0
      const zoomed = beyond + (radius - beyond) / KEY_ZOOM_FACTOR ** zoom
      // Where the wheel went closer than the limit, zooming in stays there
      const closest = Math.min(beyond + controls.minDistance, radius)
      goal.orbit.radius = Math.min(Math.max(zoomed, closest), controls.maxDistance)
    } else if (shift) {
      // theta = −bearing: the camera sits south of the target at bearing 0
      goal.orbit.theta -= dx * KEY_ROTATE_DEG * Math.PI / 180
      goal.orbit.phi = Math.min(Math.max(goal.orbit.phi + dy * KEY_TILT_DEG * Math.PI / 180, controls.minPolarAngle + 1e-3), controls.maxPolarAngle)
    } else {
      const perPx = 2 * goal.orbit.radius * Math.tan(c.fov * Math.PI / 360) / Math.max(this.container.clientHeight, 1)
      const th = goal.orbit.theta
      const forward = new Vector3(-Math.sin(th), 0, -Math.cos(th))
      const right = new Vector3(Math.cos(th), 0, -Math.sin(th))
      goal.target.addScaledVector(forward, dy * KEY_PAN_PX * perPx).addScaledVector(right, dx * KEY_PAN_PX * perPx)
    }
    this.stopCameraAnimation()
    this.keyGoal3d = goal
    this.easeTo3d(goal, KEY_EASE_MS)
  }

  /** Ease the 3D camera to a target and an orbit around it (the shorter way round); it starts at once */
  private easeTo3d(goal: View3d, ms: number) {
    const c = this.camera3d
    const controls = this.controls3d
    const fromTarget = controls.target.clone()
    const fromOrbit = this.orbit3d()
    const dTheta = wrapAngle(goal.orbit.theta - fromOrbit.theta)
    const orbit = new Spherical()
    this.animateCamera((t) => {
      controls.target.lerpVectors(fromTarget, goal.target, t)
      orbit.set(
        Math.exp(Math.log(fromOrbit.radius) + (Math.log(goal.orbit.radius) - Math.log(fromOrbit.radius)) * t),
        fromOrbit.phi + (goal.orbit.phi - fromOrbit.phi) * t,
        fromOrbit.theta + dTheta * t,
      )
      c.position.setFromSpherical(orbit).add(controls.target)
      controls.update()
    }, ms, true)
  }

  dispose() {
    this.stopCameraAnimation()
    this.canvas.removeEventListener('keydown', this.onKeyDown)
    this.canvas.removeEventListener('pointerdown', this.onPointerDown)
    this.gestures.dispose()
    this.touches.dispose()
    this.controls2d.dispose()
    this.controls3d.dispose()
  }
}

/** Angle (rad) into −π..π, for turning the shorter way round */
const wrapAngle = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI
