// Map tab: edits of the area (preset, world size, resolution, UE World Partition)
import { mapSpec } from '~/utils/const'

export const useAreaEdit = () => {
  const mapbox = useMapbox()
  const area = useArea()
  const hc = useHeightConversion()

  const defaultSize = () => mapSpec[area.preset].defaultSize || 10
  const minSize = computed(() => (mapSpec[area.preset].defaultSize || 1) / 2)
  const maxSize = computed(() => (mapSpec[area.preset].defaultSize || 25) * 4)
  const resolutions = computed(() => mapSpec[area.preset].resolutions)

  const redraw = (panTo: boolean) => setGrid(mapbox, [area.lng, area.lat], panTo)

  // No height ratio (user decision 2026-12-07): a size change leaves the height scale as set
  const changeSize = (size: number) => {
    area.sizeKm = size
    redraw(true)
  }

  const resetSize = () => {
    changeSize(defaultSize())
  }

  /** The playable area layer exists only for the presets that have one (CS1 / CS2) */
  const updatePlayLayer = () => {
    const map = mapbox.value.map
    if (!map) return
    const hasPlay = area.preset === 'cs1' || area.preset === 'cs2' || area.preset === 'cs2play'
    if (!hasPlay && map.getLayer('playArea')) {
      map.removeLayer('playArea')
      map.removeSource('play')
    }
    else if (hasPlay && !map.getLayer('playArea')) {
      map.addSource('play', { type: 'geojson', data: mapbox.value.grid?.playArea })
      addPlayLineLayer(map)
    }
  }

  /** After the preset changed: its defaults for resolution, elevation scale and size */
  const changePreset = () => {
    if (area.preset !== 'ue') area.worldPartition = false
    updatePlayLayer()
    hc.elevationScale = mapSpec[area.preset].defaultEs
    area.resolution = mapSpec[area.preset].defaultRes
    resetSize()
    redraw(false)
  }

  /** UE World Partition: the resolution follows the cells (511 px per cell, shared edges) */
  const cellsResolution = () => area.worldPartitionCells * 511 - (area.worldPartitionCells - 1)
  const changeWorldPartition = () => {
    area.resolution = area.worldPartition ? cellsResolution() : mapSpec[area.preset].defaultRes
  }
  const changeCells = () => {
    area.resolution = cellsResolution()
  }

  /** A whole area replaced (a loaded project): the map follows it (grid, playable area, center; the zoom stays) */
  const applyArea = () => {
    mapbox.value.map?.jumpTo({ center: [area.lng, area.lat] })
    updatePlayLayer()
    if (mapbox.value.map) redraw(false)
  }

  return { minSize, maxSize, resolutions, changeSize, resetSize, changePreset, changeWorldPartition, changeCells, applyArea }
}
