// Display of the preview viewer, independent of fetching: 2D / 3D, the height colors, the vertical exaggeration, the
// water surface, the elevation contours, the playable area, the correction shade, the camera and the final height range. Display only:
// the output is not changed.
// Module level, so the choices survive tab switches and apply to the next viewer.

import type { TerrainView } from '~/core/preview/TerrainView'
import { COLOR_PRESETS, WATER_DEFAULT } from '~/core/preview/colors'
import { getView } from './view'
import { shownSnapshot } from './state'
import { groundImages, loadGroundTextures } from '~/composables/useGroundTextures'
import { mapSpec } from '~/utils/const'
import { GRID_BLUE } from '~/composables/map/layers'
// Poly Haven marble_cliff_02 (CC0, https://polyhaven.com/a/marble_cliff_02), reduced to an even grayscale pattern
import rockImage from '~/assets/textures/rock.webp'
import type { ViewMode, ColorMode, LandShares, PointReading } from '~/types/preview'
import { COLOR_MODES } from '~/types/preview'

/** Values of the height exaggeration slider, evenly spaced on it: ×0.1, then ×0.5 to ×10 in steps of 0.5 */
export const EXAGGERATION_STEPS: readonly number[] = [0.1, ...Array.from({ length: 20 }, (_, i) => (i + 1) / 2)]

export const viewMode = ref<ViewMode>('3d')
/** Bumped on every frame the viewer draws: overlays in screen coordinates (depth points) follow the camera with it */
export const viewTick = ref(0)
/** Colors of the heights and the vertical exaggeration of 3D */
export const colorMode = ref<ColorMode>('grayscale')
export const exaggeration = ref(1)
/** Water surface shown (the view controls); the water stages still shape the heights */
export const showWater = ref(true)
/** Sky behind the 3D terrain and haze on it, with the realistic colors (the view controls) */
export const showSky = ref(true)
/** Border of the playable area (the view controls), where the shown preset has one */
export const showPlayArea = ref(false)
/** Playable area of the terrain in the viewer: share of the area's side; undefined without one */
export const playAreaPart = computed(() => shownSnapshot.value && mapSpec[shownSnapshot.value.gridType].grid.play)
const applyPlayArea = () => getView()?.setPlayArea(showPlayArea.value ? playAreaPart.value : undefined, GRID_BLUE)
/** Intervals (m) of the elevation contours the view controls button cycles through; 0 = none */
export const CONTOUR_STEPS = [0, 5, 10, 20, 50, 100] as const
export const contourStep = ref<number>(0)
/**
 * The correction point editing screen (2D) is open: the contours are off there and come back as they were when it
 * closes (user decision 2026-12-12). contourStep keeps the choice; the viewer gets 0 meanwhile
 */
export const contourSuppressed = ref(false)
/** Step the viewer draws */
const shownContourStep = () => (contourSuppressed.value ? 0 : contourStep.value)
/** The correction editing screen is open: the water is shaded by the correction */
let correctionShade = false
/** Heights (m) from which on the output cuts off (encodeFit), tinted; the viewport sets them while the Download tab is open */
let fitRange: { lowest?: number, highest?: number } = {}

const HEIGHT_RANGE_DELAY_MS = 300
/** Lowest / highest final height inside the area of the last Preview (header of the preview tabs) */
export const heightRange = shallowRef<{ min: number, max: number }>()
/** Water and flat to steep land of the same heights (status bar), in the playable area where the preset has one; none until the water is there */
export const landShares = shallowRef<LandShares>()
/** The point picked in the view with a click, right-click or tap (normalized area coordinates) and what it reads */
export const pickedPoint = shallowRef<{ x: number, y: number, reading: PointReading }>()
/** The last pick and the point before it: a double-click, which zooms, puts that back. Its two clicks count as one pick */
let lastPick: { time: number, before: typeof pickedPoint.value } | undefined
const DOUBLE_CLICK_MS = 500

const readPoint = (x: number, y: number) => {
  try {
    const reading = getView()?.readPoint(x, y)
    return reading && { x, y, reading }
  } catch {
    return undefined
  }
}
/** Beside the area the point goes away */
const pickPoint = (px: number, py: number, button: 'left' | 'right') => {
  // Where the depth points are edited a left click clears their selection, a right-click still reads
  if (contourSuppressed.value && button === 'left') return
  const time = performance.now()
  lastPick = { time, before: lastPick && time - lastPick.time < DOUBLE_CLICK_MS ? lastPick.before : pickedPoint.value }
  const p = getView()?.pointAt(px, py)
  pickedPoint.value = p && readPoint(p.x, p.y)
}
const undoPick = () => {
  if (!lastPick) return
  pickedPoint.value = lastPick.before
  lastPick = undefined
}
export const clearPickedPoint = () => {
  pickedPoint.value = undefined
  lastPick = undefined
}
/** Where the picked point is on the screen (CSS pixels in the stage), on the water where there is some; undefined behind the camera */
export const pickedOnScreen = () => {
  const p = pickedPoint.value
  return p && getView()?.pointToScreen(p.x, p.y, p.reading.height + (p.reading.depth ?? 0))
}

let rangeTimer: ReturnType<typeof setTimeout> | undefined
/** Read the range back a moment after the last change (a full-grid GPU read-back) */
const scheduleHeightRange = () => {
  clearTimeout(rangeTimer)
  rangeTimer = setTimeout(() => {
    try {
      const preset = shownSnapshot.value?.gridType
      const r = getView()?.readFinalHeights(preset && mapSpec[preset].grid.play)
      heightRange.value = r?.range
      landShares.value = r?.shares
      const p = pickedPoint.value
      if (p) pickedPoint.value = readPoint(p.x, p.y)
    } catch {
      clearHeightRange()
    }
  }, HEIGHT_RANGE_DELAY_MS)
}
/** Another terrain is coming: no shares of the last one beside it until the next read-back */
export const clearLandShares = () => {
  landShares.value = undefined
}
export const clearHeightRange = () => {
  heightRange.value = undefined
  clearLandShares()
}

/** The ground of the realistic colors, with the images of the user (ADR 0025) once the saved ones are read */
const showGround = async () => {
  await loadGroundTextures()
  if (colorMode.value === 'realistic') await getView()?.setGroundImages(rockImage, groundImages.value)
}

type DisplaySettings = ReturnType<typeof useAppSettings>['display']
/** Settings > Display, bound by the session in setup (Nuxt composables are not called here) */
let displaySettings: (() => DisplaySettings) | undefined

/**
 * Land colors of the color mode (grayscale fixed, the color mode from Settings > Display; realistic: procedural, with
 * the land colors' contours) and the water color
 */
const applyColors = () => {
  const view = getView()
  if (!view || !displaySettings) return
  const d = displaySettings()
  if (colorMode.value === 'grayscale') view.setColorStops(COLOR_PRESETS.grayscale)
  else view.setColorStops(d.landStops.map(s => [s.at / 100, s.color] as const), true)
  const realistic = colorMode.value === 'realistic'
  view.setRealistic(realistic)
  if (realistic) void showGround()
  const auto = d.waterColorMode === 'auto'
  view.setWaterColor(auto ? WATER_DEFAULT.color : d.waterColor, (realistic ? d.waterOpacityRealistic : d.waterOpacity) / 100, auto)
}

/** Settings > Display for the colors; the first call binds them and watches them, later calls do nothing */
export const bindDisplaySettings = (settings: () => DisplaySettings) => {
  if (displaySettings) return
  displaySettings = settings
  // Detached: lives with the module, not with the first component that called the session
  effectScope(true).run(() => {
    watch(settings, applyColors, { deep: true })
    watch(groundImages, applyColors)
    watch(playAreaPart, applyPlayArea)
  })
}

/** A new viewer takes the current display */
export const setupDisplay = (v: TerrainView) => {
  v.setMode(viewMode.value)
  v.onRender = () => { viewTick.value++ }
  v.onHeightsChange = scheduleHeightRange
  v.onPick = (p, button) => pickPoint(p.x, p.y, button)
  v.onUnpick = undoPick
  v.setCorrectionShade(correctionShade)
  applyColors()
  v.setExaggeration(exaggeration.value)
  v.setContourStep(shownContourStep())
  v.setSky(showSky.value)
  applyPlayArea()
  v.setFitRange(fitRange.lowest, fitRange.highest)
}

export const setViewMode = (m: ViewMode) => {
  viewMode.value = m
  getView()?.setMode(m)
}
/** The reset button: the camera eases back */
export const resetCamera = () => getView()?.resetCamera(true)
export const setColorMode = (m: ColorMode) => {
  colorMode.value = m
  applyColors()
}
/** The colors button: the next mode of COLOR_MODES */
export const cycleColorMode = () => setColorMode(COLOR_MODES[(COLOR_MODES.indexOf(colorMode.value) + 1) % COLOR_MODES.length]!)
/** x: one of EXAGGERATION_STEPS */
export const setExaggeration = (x: number) => {
  exaggeration.value = x
  getView()?.setExaggeration(x)
}
export const setShowWater = (on: boolean) => {
  showWater.value = on
  getView()?.setWaterDisplay(on, false)
}
export const setShowSky = (on: boolean) => {
  showSky.value = on
  getView()?.setSky(on)
}
export const setShowPlayArea = (on: boolean) => {
  showPlayArea.value = on
  applyPlayArea()
}
/** The contours button: the next interval of CONTOUR_STEPS, back to none after the last */
export const cycleContourStep = () => {
  if (contourSuppressed.value) return
  const i = CONTOUR_STEPS.indexOf(contourStep.value as typeof CONTOUR_STEPS[number])
  const wasOff = contourStep.value === 0
  contourStep.value = CONTOUR_STEPS[(i + 1) % CONTOUR_STEPS.length]!
  getView()?.setContourStep(contourStep.value)
  // The elevation labels come from the read-back of the final heights: read them now that the contours are on
  if (wasOff) scheduleHeightRange()
}
/** The correction point editing screen opened (true) or closed: contours off there, back as they were after */
export const setContourSuppressed = (on: boolean) => {
  if (contourSuppressed.value === on) return
  contourSuppressed.value = on
  getView()?.setContourStep(shownContourStep())
  // The points may have changed the heights: the labels need a new read-back
  if (shownContourStep() > 0) scheduleHeightRange()
}
export const setCorrectionShade = (on: boolean) => {
  correctionShade = on
  getView()?.setCorrectionShade(on)
}
/** Tint the heights below lowest and above highest (m), which do not fit the output; undefined: none on that side */
export const setFitRange = (lowest?: number, highest?: number) => {
  if (fitRange.lowest === lowest && fitRange.highest === highest) return
  fitRange = { lowest, highest }
  getView()?.setFitRange(lowest, highest)
}
/** 2D view: normalized area coordinates (x right, y down, 0..1) <-> CSS pixels in the stage */
export const toScreen = (x: number, y: number) => getView()?.normalizedToScreen(x, y)
export const toNormalized = (px: number, py: number) => getView()?.screenToNormalized(px, py)
