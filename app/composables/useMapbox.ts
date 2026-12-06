import mapboxgl, { Map, type GeoJSONSource } from 'mapbox-gl'
import * as turf from '@turf/turf'
import type { Position } from 'geojson'
import type { Mapbox, Grid, LngLat, GridPositions, GridSpec } from '~/types/types'

export const getGridAngle = (mapbox?: Ref<Mapbox>) => {
  const _mapbox = mapbox || useMapbox()
  const point1 = [_mapbox.value.settings.lng, _mapbox.value.settings.lat]
  const point2 = _mapbox.value.grid?.gridArea.features[0].geometry.coordinates[0][0] // default: -135
  return (turf.rhumbBearing(point1, point2!) + 315) % 360 - 180
}

/**
 * The area frame without grid cells (Ver3 2026-12-07). Same steps as the DEM sampling (core/proxy/grid.ts gridToWorld):
 * buffer the center to get the N / S / E / W distances, take them in world pixels and make the pixel-exact square
 * (Web Mercator stretches north-south, the DEM is a raster), then turn it with a rotation matrix about the center
 * (clockwise-positive) and convert back to lng / lat. Every shape is a square given as fractions of that square
 * (u from the west edge, v from the south edge, 0–1). Ring order bl, tl, tr, br as the Ver2 cells
 */
type Box = [u0: number, v0: number, u1: number, v1: number]
const centered = (f: number): Box => [(1 - f) / 2, (1 - f) / 2, (1 + f) / 2, (1 + f) / 2]

const ring = (point: (u: number, v: number) => Position, [u0, v0, u1, v1]: Box): Position[] =>
  [point(u0, v0), point(u0, v1), point(u1, v1), point(u1, v0), point(u0, v0)]

const fixLng = (position: Position) => {
  const _lng = ((position[0] + 540) % 360) - 180
  return { Longitude: _lng, Latitude: position[1] }
}

/** Corners of the area and of the playable area (debug output of the Ver2 preview) */
export const getPoint = (grid: Grid) => {
  const toPositions = (r: Position[]): GridPositions => {
    const [bottomleft, topleft, topright, bottomright] = r as [Position, Position, Position, Position]
    const pts = [bottomleft, topleft, topright, bottomright]
    const sides = {
      north: Math.max(...pts.map(p => p[1]!)),
      south: Math.min(...pts.map(p => p[1]!)),
      east: ((Math.max(...pts.map(p => p[0]!)) + 540) % 360) - 180,
      west: ((Math.min(...pts.map(p => p[0]!)) + 540) % 360) - 180,
    }
    return { topleft: fixLng(topleft), topright: fixLng(topright), bottomleft: fixLng(bottomleft), bottomright: fixLng(bottomright), sides }
  }
  const gridCorner = toPositions(grid.gridArea.features[0]!.geometry.coordinates[0]!)
  const playAreaCorner = grid.playArea ? toPositions(grid.playArea.geometry.coordinates[0]!) : undefined
  return { gridCorner, playAreaCorner }
}

/** The pixel-square area: its side in z0 world pixels (256 px a tile) and lng / lat of a point given as fractions */
export const areaFrame = (lng: number, lat: number, size: number, angle: number) => {
  const square = getExtentInWorldCoords(lng, lat, size)
  const side = square.topright.x - square.topleft.x
  const cos = Math.cos(angle * Math.PI / 180)
  const sin = Math.sin(angle * Math.PI / 180)
  const point = (u: number, v: number): Position => {
    // Offset from the center in world pixels (y down), then the rotation
    const dx = (u - 0.5) * side
    const dy = (0.5 - v) * side
    return [
      pixel2lng(square.centerX + cos * dx - sin * dy, 0),
      pixel2lat(square.centerY + sin * dx + cos * dy, 0),
    ]
  }
  return { side, point }
}

/** Centered square of side f (fraction of the area side) */
export const centeredSquare = (point: (u: number, v: number) => Position, f: number) => turf.polygon([ring(point, centered(f))])

export const getGrid = (grid: GridSpec, lng: number, lat: number, size: number, angle: number) => {
  const { point } = areaFrame(lng, lat, size, angle)

  const area = turf.polygon([ring(point, [0, 0, 1, 1])])
  const playArea = grid.play ? turf.polygon([ring(point, centered(grid.play))]) : undefined
  const center = centered(grid.center)
  const centerArea = turf.polygon([ring(point, center)])
  // Ver2 rotate areas: one polygon whose holes are the other corners, as before (bl, tl, tr, br)
  const r = grid.rotate
  const rotateArea = turf.multiPolygon([[
    ring(point, [0, 0, r, r]),
    ring(point, [0, 1 - r, r, 1]),
    ring(point, [1 - r, 1 - r, 1, 1]),
    ring(point, [1 - r, 0, 1, r]),
  ]])
  const [bl, tl, tr, br] = [point(0, 0), point(0, 1), point(1, 1), point(1, 0)]
  const sideLines = turf.multiLineString([[bl, tl], [tl, tr], [tr, br], [br, bl]])
  // Ver2 direction mark: from the move area's bottom corners to the middle of its top edge
  const top = point(0.5, center[3])
  const direction = turf.multiLineString([[point(center[0], center[1]), top], [top, point(center[2], center[1])]])

  const result: Grid = { gridArea: turf.featureCollection([area]), playArea, centerArea, rotateArea, sideLines, direction }
  return result
}

export const setGrid = (mapbox: Ref<Mapbox>, lnglat: LngLat, panTo: boolean) => {
  const _lng = ((lnglat[0] + 540) % 360) - 180
  let _lat = lnglat[1]
  if (lnglat[1] > 85) {
    _lat = 85
  } else if (lnglat[1] < -85) {
    _lat = -85
  }

  mapbox.value.isUpdating = true
  mapbox.value.settings.lng = _lng
  mapbox.value.settings.lat = _lat
  const gridSpec = mapSpec[mapbox.value.settings.gridInfo].grid

  mapbox.value.grid = getGrid(gridSpec, _lng, _lat, mapbox.value.settings.size, mapbox.value.settings.angle);

  (mapbox.value.map?.getSource('grid') as GeoJSONSource).setData(mapbox.value.grid.gridArea)
  if (mapbox.value.grid.playArea) {
    (mapbox.value.map?.getSource('play') as GeoJSONSource).setData(mapbox.value.grid.playArea)
  }
  (mapbox.value.map?.getSource('center') as GeoJSONSource).setData(mapbox.value.grid.centerArea);
  (mapbox.value.map?.getSource('rotate') as GeoJSONSource).setData(mapbox.value.grid.rotateArea);
  (mapbox.value.map?.getSource('side') as GeoJSONSource).setData(mapbox.value.grid.sideLines);
  (mapbox.value.map?.getSource('direction') as GeoJSONSource).setData(mapbox.value.grid.direction)
  updateGridHandles(mapbox.value.map, mapbox.value.grid, mapbox.value.settings)

  mapbox.value.settings.zoom = mapbox.value.map!.getZoom()

  mapbox.value.isUpdating = false
  if (panTo) {
    mapbox.value.map?.panTo([mapbox.value.settings.lng, mapbox.value.settings.lat])
  }
  useEvent('map:changeLngLat', [mapbox.value.settings.lng, mapbox.value.settings.lat])
}

export const createMapInstance = () => {
  const mapbox = useMapbox()
  const config = useRuntimeConfig()

  mapboxgl.workerCount = 4

  mapbox.value.map = new Map({
    accessToken: config.public.mapboxToken,
    antialias: true,
    container: 'map',
    style: initialValue.style,
    center: [mapbox.value.settings.lng, mapbox.value.settings.lat],
    zoom: mapbox.value.settings.zoom,
  })

  const gridSpec = mapSpec[mapbox.value.settings.gridInfo].grid

  mapbox.value.grid = getGrid(
    gridSpec,
    mapbox.value.settings.lng,
    mapbox.value.settings.lat,
    mapbox.value.settings.size,
    mapbox.value.settings.angle,
  )
}

export const useMapbox = () => {
  const mapbox = useState<Mapbox>('mapbox', () => {
    const map = undefined
    const grid = undefined
    const settings = useDefineSettings().value
    return {
      map,
      grid,
      settings,
      isUpdating: false,
    }
  })
  return mapbox
}

/**
 *    grid features ~ turf.squareGrid (Figure 1)
 *
 *    +---+---+---+---+---+---+---+---+---+
 *    | 8 |17 |26 |   |   |   |   |   |80 |
 *    +---+---+---+---+---+---+---+---+---+
 *    | 7 |   |   |   |   |   |   |   |   |
 *    +---+---1---+---+---+---+---2---+---+
 *    | 6 |   |24 | P | P | P |60 |   |   |
 *    +---+---+---+---+---+---+---+---+---+
 *    | 5 |   | P | P | P |50 | P |   |   |
 *    +---+---+---+---1---2---+---+---+---+
 *    | 4 |   | P | P |40 | P | P |   |   |
 *    +---+---+---+---0---3---+---+---+---+
 *    | 3 |   | P |30 | P | P | P |   |   |
 *    +---+---+---+---+---+---+---+---+---+
 *    | 2 |   |20 | P | P | P |56 |   |   |
 *    +---+---0---+---+---+---+---3---+---+
 *    | 1 |   |   |   |   |   |   |   |   |
 *    +---+---+---+---+---+---+---+---+---+
 *    | 0 | 9 |18 |   |   |   |   |   |72 |
 *    +---+---+---+---+---+---+---+---+---+
 *
 *    1---2
 *    |   |
 *    0/4-3
 */
