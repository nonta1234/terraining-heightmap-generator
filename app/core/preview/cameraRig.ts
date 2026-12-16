/**
 * Cameras and controls of the preview (ADR 0008): which mode is shown, the Mapbox-like controls (3D: left drag pan,
 * right drag rotate / tilt, wheel zoom to cursor; 2D: pan and zoom only), the eased camera reset, the keyboard moves
 * and the eased 2D <-> 3D switch. Positions are in scene units (km); the plane spans `plane`
 */
import { OrthographicCamera, PerspectiveCamera, Spherical, Vector3 } from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'
import type { RasterSize } from '~/types/grid'
import type { ViewMode } from '~/types/preview'

/** Duration of the eased camera reset (ms) */
const CAMERA_EASE_MS = 600
/**
 * Keyboard moves on the focused view (like the Map tab, mapbox-gl's keyboard handler): arrow keys pan by KEY_PAN_PX
 * screen pixels, + / - zoom in / out by KEY_ZOOM_FACTOR, Shift + Left / Right rotates by KEY_ROTATE_DEG (2D and 3D)
 * and in 3D Shift + Up / Down tilts by KEY_TILT_DEG (user decisions 2026-12-09). Each move eases over KEY_EASE_MS; repeated keys
 * add up
 */
const KEY_PAN_PX = 100
const KEY_ROTATE_DEG = 15
const KEY_TILT_DEG = 10
/** One zoom level, as on the map */
const KEY_ZOOM_FACTOR = 2
const KEY_EASE_MS = 300
/**
 * 2D <-> 3D switch (user decision 2026-12-09): the 3D camera turns between straight down and its tilt while the
 * relief rises from flat, over SWITCH_MS. Straight down and flat, the perspective view of the plane matches the 2D
 * view, so 2D takes over (or hands over) without a jump
 */
const SWITCH_MS = 300
/** Polar angle (rad) of "straight down": not 0, so that the camera keeps its bearing */
const TOP_PHI = 1e-3

interface CameraRigHooks {
  /** Draw on the next frame */
  requestRender: () => void
  /** Relief of the 3D scene during a switch: 1 normal, 0 flat */
  setDisplace: (value: number) => void
  /** Whether a terrain is shown (no switch animation and no keyboard moves before) */
  hasContent: () => boolean
}

export class CameraRig {
  mode: ViewMode = '3d'
  readonly camera2d = new OrthographicCamera(-1, 1, 1, -1, -1000, 1000)
  readonly camera3d = new PerspectiveCamera(45, 1, 0.01, 1000)
  /** Width and height of the plane (km) */
  plane: RasterSize = { width: 1, height: 1 }
  private controls2d: MapControls
  private controls3d: MapControls
  /** Frame of the eased camera move (reset or keyboard), 0 when none */
  private cameraFrame = 0
  /** Where the keyboard move under way ends, so that a key pressed during it adds to it */
  private keyGoal2d?: { x: number, y: number, zoom: number, bearing: number }
  private keyGoal3d?: { target: Vector3, orbit: Spherical }
  /** A 2D <-> 3D switch under way: sets its end state at once */
  private finishSwitch?: () => void

  constructor(private canvas: HTMLCanvasElement, private container: HTMLElement, private hooks: CameraRigHooks) {
    // Focusable for the keyboard moves; a click on the view focuses it too
    canvas.tabIndex = 0
    canvas.setAttribute('role', 'application')
    canvas.setAttribute('aria-label', 'Terrain preview. Arrow keys move the view, the plus and minus keys zoom, and Shift with the left and right arrow keys rotates it; in 3D, Shift with the up and down arrow keys tilts it.')
    canvas.addEventListener('keydown', this.onKeyDown)
    canvas.addEventListener('pointerdown', this.onPointerDown)

    this.controls2d = new MapControls(this.camera2d, canvas)
    this.controls2d.enableRotate = false
    this.controls2d.screenSpacePanning = true
    this.controls2d.zoomToCursor = true
    this.controls2d.enabled = false
    this.controls2d.addEventListener('change', hooks.requestRender)
    this.controls2d.addEventListener('start', this.stopCameraAnimation)

    this.controls3d = new MapControls(this.camera3d, canvas)
    this.controls3d.zoomToCursor = true
    this.controls3d.maxPolarAngle = Math.PI / 2 - 0.05
    this.controls3d.addEventListener('change', hooks.requestRender)
    this.controls3d.addEventListener('start', this.stopCameraAnimation)
  }

  /** The camera of the mode shown */
  get camera() {
    return this.mode === '2d' ? this.camera2d : this.camera3d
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

  // Focused by a click: no focus ring (it shows when the view is reached with Tab)
  private onPointerDown = () => {
    this.canvas.focus({ preventScroll: true, focusVisible: false })
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !this.hooks.hasContent()) return
    // Not while switching between 2D and 3D (the keys would act on the mode being left)
    if (this.finishSwitch) {
      if (e.key.startsWith('Arrow') || '+=-_'.includes(e.key)) e.preventDefault()
      return
    }
    // + (also = and the keypad +, with or without Shift) zooms in, - (also _) zooms out
    const zoom = e.key === '+' || e.key === '=' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0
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
    const dBearing = wrapAngle(goal.bearing - from.bearing)
    this.stopCameraAnimation()
    this.keyGoal2d = goal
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
    }, KEY_EASE_MS, true)
  }

  /**
   * 3D: pan along the ground in the camera's heading (Up = forward), or with Shift rotate (Left / Right, the bearing
   * goes down / up as on the map) and tilt (Up = towards the horizon); zoom towards the target within the distance
   * limits
   */
  private keyMove3d(dx: number, dy: number, shift: boolean, zoom: number) {
    const c = this.camera3d
    const controls = this.controls3d
    const fromTarget = controls.target.clone()
    const fromOrbit = new Spherical().setFromVector3(c.position.clone().sub(fromTarget))
    const base = this.keyGoal3d ?? { target: fromTarget, orbit: fromOrbit }
    const goal = { target: base.target.clone(), orbit: base.orbit.clone() }
    if (zoom) {
      goal.orbit.radius = Math.min(Math.max(goal.orbit.radius / KEY_ZOOM_FACTOR ** zoom, controls.minDistance), controls.maxDistance)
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
    // The shorter way round from where the camera is now
    const dTheta = wrapAngle(goal.orbit.theta - fromOrbit.theta)
    this.stopCameraAnimation()
    this.keyGoal3d = goal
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
    }, KEY_EASE_MS, true)
  }

  dispose() {
    this.stopCameraAnimation()
    this.canvas.removeEventListener('keydown', this.onKeyDown)
    this.canvas.removeEventListener('pointerdown', this.onPointerDown)
    this.controls2d.dispose()
    this.controls3d.dispose()
  }
}

/** Angle (rad) into −π..π, for turning the shorter way round */
const wrapAngle = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI
