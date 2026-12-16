// Map tab: edits of the area (preset, world size, resolution, UE World Partition)
import { areaHeightKm, areaSizeOf, areaWidthRange, mapSpec, otherResolution, worldPartitionResolution } from '~/utils/const'

export const useAreaEdit = () => {
  const mapbox = useMapbox()
  const area = useArea()
  const hc = useHeightConversion()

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
    changeSize(areaSizeOf(area.preset).default)
  }

  /** After the preset changed: its defaults for resolution, elevation scale and size */
  const changePreset = () => {
    if (area.preset !== 'ue') area.worldPartition = false
    hc.elevationScale = mapSpec[area.preset].defaultEs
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

  return { sizeRange, heightKm, heightRange, resolutions, changeSize, changeHeight, reshape, changeResolutionW, changeResolutionH, resetSize, changePreset, changeWorldPartition, changeCells, applyArea }
}
