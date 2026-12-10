// Geometry of the area frame on the map (pure functions, lng / lat): the frame, the playable area, the hit areas, the
// handle points and the move area. The layers that show them are in utils/gridHandles.ts.
import * as turf from '@turf/turf'
import type { Feature, FeatureCollection, Point, Position } from 'geojson'
import type { Area, Grid, GridSpec } from '~/types/types'
import { getExtentInWorldCoords } from '~/utils/getExtent'
import { pixel2lat, pixel2lng } from '~/utils/tiles'

/**
 * The area frame without grid cells (2026-12-07). Same steps as the DEM sampling (core/grid/sampleGrid.ts gridToWorld):
 * buffer the center to get the N / S / E / W distances, take them in world pixels and make the pixel-exact square
 * (Web Mercator stretches north-south, the DEM is a raster), then turn it with a rotation matrix about the center
 * (clockwise-positive) and convert back to lng / lat. Every shape is a square given as fractions of that square
 * (u from the west edge, v from the south edge, 0–1). Ring order bl, tl, tr, br
 */
type Box = [u0: number, v0: number, u1: number, v1: number]
const centered = (f: number): Box => [(1 - f) / 2, (1 - f) / 2, (1 + f) / 2, (1 + f) / 2]

const ring = (point: (u: number, v: number) => Position, [u0, v0, u1, v1]: Box): Position[] =>
  [point(u0, v0), point(u0, v1), point(u1, v1), point(u1, v0), point(u0, v0)]

/** The pixel-square area: its side in z0 world pixels (256 px a tile) and lng / lat of a point given as fractions */
const areaFrame = (lng: number, lat: number, size: number, angle: number) => {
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
const centeredSquare = (point: (u: number, v: number) => Position, f: number) => turf.polygon([ring(point, centered(f))])

/** Shapes of the area frame for a preset (mapSpec grid: the playable area and the center square as fractions) */
export const frameGeometry = (grid: GridSpec, lng: number, lat: number, size: number, angle: number) => {
  const { point } = areaFrame(lng, lat, size, angle)

  const area = turf.polygon([ring(point, [0, 0, 1, 1])])
  const playArea = grid.play ? turf.polygon([ring(point, centered(grid.play))]) : undefined
  const centerArea = turf.polygon([ring(point, centered(grid.center))])
  const [bl, tl, tr, br] = [point(0, 0), point(0, 1), point(1, 1), point(1, 0)]
  const sideLines = turf.multiLineString([[bl, tl], [tl, tr], [tr, br], [br, bl]])

  const result: Grid = { gridArea: turf.featureCollection([area]), playArea, centerArea, sideLines }
  return result
}

export type HandleKind = 'rotate' | 'resize' | 'corner'

/** Handle points: kind, and the icon rotation (deg, clockwise, map aligned) */
const gridHandles = (grid: Grid, angle: number): Feature<Point>[] => {
  const features: Feature<Point>[] = []
  const add = (p: Position, kind: HandleKind) => features.push(turf.point(p, { part: 'handle', kind, rotate: angle }))
  // Side lines: 0 left (bl → tl), 1 top, 2 right, 3 bottom
  const sides = grid.sideLines.geometry.coordinates
  const mid = (i: number) => turf.midpoint(sides[i]![0]!, sides[i]![1]!).geometry.coordinates
  add(mid(1), 'rotate')
  for (const i of [0, 2, 3]) add(mid(i), 'resize')
  // Corners bl, tl, tr, br: resize too (they are the ends of the edges)
  for (const l of sides) add(l[0]!, 'corner')
  return features
}

/** The area as one polygon: the shade is one feature instead of one per grid cell (CS2: 576) */
const frameArea = (grid: Grid) => {
  const corners = grid.sideLines.geometry.coordinates.map(l => l[0]!)
  return turf.polygon([[...corners, corners[0]!]])
}

/** Part of the frame a feature draws: the layers pick theirs with a filter on it */
export type FramePart = 'area' | 'frame' | 'play' | 'handle'

/**
 * Everything of the frame that is seen, in one collection for one GeoJSON source: one setData moves the shade, the
 * frame, the playable area and the handles in the same frame (separate sources are parsed apart in the workers and
 * land in different frames while the area is dragged). The playable area is there only for the presets that have one
 */
export const frameFeatures = (grid: Grid, angle: number): FeatureCollection => {
  const part = (f: Feature, p: FramePart): Feature => ({ ...f, properties: { ...f.properties, part: p } })
  const features: Feature[] = [part(frameArea(grid), 'area'), part(grid.sideLines, 'frame')]
  if (grid.playArea) features.push(part(grid.playArea, 'play'))
  features.push(...gridHandles(grid, angle))
  return turf.featureCollection(features)
}

/** Move area of the map (user decision 2026-12-07): 1/5 of the area side for every preset, and at least this
 * many screen px a side so that it stays easy to grab when zoomed out; at most 0.6 of the side, leaving the edges
 * for resizing */
const MOVE_FRACTION = 1 / 5
const MOVE_MIN_PX = 48
const MOVE_MAX_FRACTION = 0.6

export const moveArea = (s: Area, zoom: number) => {
  const { side, point } = areaFrame(s.lng, s.lat, s.sizeKm, s.angle)
  // Mapbox GL draws the world 512 px wide at zoom 0: z0 world px (256 a tile) × 2^(zoom + 1)
  const screenSide = side * 2 ** (zoom + 1)
  return centeredSquare(point, Math.min(Math.max(MOVE_FRACTION, MOVE_MIN_PX / screenSide), MOVE_MAX_FRACTION))
}
