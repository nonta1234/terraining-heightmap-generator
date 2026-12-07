// Ver3 Map tab: edits of the area (preset, world size, resolution, UE World Partition). Same rules as the Ver2 general
// controls (GeneralCtrls.vue), so both UIs leave the shared settings in the same state; without the Ver2-only parts
// (panel height event, alert on a missing key)
import { mapSpec } from '~/utils/const'

export const useAreaEdit = () => {
  const mapbox = useMapbox()
  const s = () => mapbox.value.settings

  const defaultSize = () => mapSpec[s().gridInfo].defaultSize || 10
  const minSize = computed(() => (mapSpec[s().gridInfo].defaultSize || 1) / 2)
  const maxSize = computed(() => (mapSpec[s().gridInfo].defaultSize || 25) * 4)
  const resolutions = computed(() => mapSpec[s().gridInfo].resolutions)

  /** Height ratio of the height conversion: kept across size changes when it is pinned (Ver2 behavior) */
  const hScale = () => defaultSize() / s().size

  const redraw = (panTo: boolean) => setGrid(mapbox, [s().lng, s().lat], panTo)

  const changeSize = (size: number) => {
    const ratio = s().vertScale / hScale()
    s().size = size
    if (s().fixedRatio) s().vertScale = ratio * hScale()
    redraw(true)
    useEvent('map:changeMapSize', size)
  }

  const resetSize = () => {
    changeSize(defaultSize())
    // Ratio back to 1 (Ver2 onSizeReset)
    s().vertScale = hScale()
  }

  /** The playable area layer exists only for the presets that have one (CS1 / CS2) */
  const updatePlayLayer = () => {
    const map = mapbox.value.map
    if (!map) return
    const hasPlay = s().gridInfo === 'cs1' || s().gridInfo === 'cs2' || s().gridInfo === 'cs2play'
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
    if (s().gridInfo !== 'ue') s().worldPartition = false
    updatePlayLayer()
    s().elevationScale = mapSpec[s().gridInfo].defaultEs
    s().resolution = mapSpec[s().gridInfo].defaultRes
    resetSize()
    redraw(false)
    saveSettings(s())
  }

  /** UE World Partition: the resolution follows the cells (511 px per cell, shared edges) */
  const cellsResolution = () => s().wpCells * 511 - (s().wpCells - 1)
  const changeWorldPartition = () => {
    s().resolution = s().worldPartition ? cellsResolution() : mapSpec[s().gridInfo].defaultRes
    saveSettings(s())
  }
  const changeCells = () => {
    s().resolution = cellsResolution()
  }

  /** Custom preset: resolution or sampling picked */
  const saveArea = () => saveSettings(s())

  /** A whole area replaced (a loaded project): saved, and the map follows it (grid, playable area, center, zoom) */
  const applyArea = () => {
    // The camera first: setGrid reads the zoom back from the map
    mapbox.value.map?.jumpTo({ center: [s().lng, s().lat], zoom: s().zoom })
    updatePlayLayer()
    if (mapbox.value.map) redraw(false)
    saveSettings(s())
  }

  return { minSize, maxSize, resolutions, changeSize, resetSize, changePreset, changeWorldPartition, changeCells, saveArea, applyArea }
}
