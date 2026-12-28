// Map tab: edits of the area (preset, world size, resolution, UE World Partition)
import { areaHeightKm, areaWidthRange, mapSpec, otherResolution, presetWidthKm, worldPartitionResolution } from '~/utils/const'
import { nearestTf3Shape, tf3ShapeOf, type Tf3Ratio, type Tf3Shape, type Tf3Size } from '~/utils/tf3'
import type { MapType } from '~/types/area'

/** TF3: the map picked last. Two maps have the same resolutions (Tiny 1:3 and 1:4), so these alone cannot tell which */
const tf3Picked = shallowRef<Tf3Shape>()

export const useAreaEdit = () => {
  const mapbox = useMapbox()
  const area = useArea()
  const hc = useHeightConversion()
  const { heightmap } = useExportSettings()

  /** Range of the width (km), with both sides within the sizes of the preset */
  const sizeRange = computed(() => areaWidthRange(area))
  /** Height (km) of the area and its range: follows the width, the resolutions give the shape */
  const heightKm = computed(() => areaHeightKm(area))
  const heightRange = computed(() => {
    const ratio = areaHeightKm({ ...area, sizeKm: 1 })
    return { min: sizeRange.value.min * ratio, max: sizeRange.value.max * ratio }
  })
  const resolutions = computed(() => mapSpec[area.preset].resolutions)

  const redraw = (panTo: boolean) => setGrid([area.lng, area.lat], panTo)

  // No height ratio (user decision 2026-12-07): a size change leaves the height scale as set
  const changeSize = (size: number) => {
    area.sizeKm = size
    redraw(true)
  }

  /** The height typed in: the width goes with it, the shape stays */
  const changeHeight = (height: number) => {
    const { min, max } = sizeRange.value
    changeSize(Math.min(Math.max(height / areaHeightKm({ ...area, sizeKm: 1 }), min), max))
  }

  /** Custom: the shape changed (a resolution or the sampling). The width stays unless the height leaves its range */
  const reshape = () => {
    const { min, max } = sizeRange.value
    area.sizeKm = Math.min(Math.max(area.sizeKm, min), max)
    redraw(false)
  }
  const changeResolutionW = () => {
    area.resolutionH = otherResolution(area.resolution, area.resolutionH)
    reshape()
  }
  const changeResolutionH = () => {
    area.resolution = otherResolution(area.resolutionH, area.resolution)
    reshape()
  }

  const resetSize = () => {
    changeSize(presetWidthKm(area))
  }

  /** What a change to this preset does to the output: its elevation scale and base level, and PNG where the game reads only that */
  const applyPresetOutput = (preset: MapType) => {
    const spec = mapSpec[preset]
    hc.elevationScale = spec.defaultEs
    hc.baseLevel = spec.defaultBase
    if (spec.pngOnly) heightmap.format = 'png'
  }

  /** TF3: the map size and ratio, read from the resolutions */
  const tf3Shape = computed(() => {
    const p = tf3Picked.value
    return p?.w === area.resolution && p.h === area.resolutionH ? p : nearestTf3Shape(area.resolution, area.resolutionH)
  })
  /** TF3: another map size or ratio, at its size in the game */
  const changeTf3 = (size: Tf3Size, ratio: Tf3Ratio) => {
    const shape = tf3ShapeOf(size, ratio)
    tf3Picked.value = shape
    area.resolution = shape.w
    area.resolutionH = shape.h
    resetSize()
  }

  /** After the preset changed: its defaults for resolution, height conversion and size */
  const changePreset = () => {
    if (area.preset !== 'ue') area.worldPartition = false
    applyPresetOutput(area.preset)
    area.resolution = area.resolutionH = mapSpec[area.preset].defaultRes
    resetSize()
    redraw(false)
  }

  const cellsResolution = () => worldPartitionResolution(area.worldPartitionCells)
  const changeWorldPartition = () => {
    area.resolution = area.worldPartition ? cellsResolution() : mapSpec[area.preset].defaultRes
  }
  const changeCells = () => {
    area.resolution = cellsResolution()
  }

  /** A whole area replaced (a loaded project): the map follows it (grid, playable area, center; the zoom stays) */
  const applyArea = () => {
    mapbox.value.map?.jumpTo({ center: [area.lng, area.lat] })
    if (mapbox.value.map) redraw(false)
  }

  return { sizeRange, heightKm, heightRange, resolutions, changeSize, changeHeight, reshape, changeResolutionW, changeResolutionH, resetSize, changePreset, applyPresetOutput, tf3Shape, changeTf3, changeWorldPartition, changeCells, applyArea }
}
