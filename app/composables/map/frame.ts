// Geometry of the area frame on the map (pure functions, lng / lat): the frame, the playable area, the hit areas, the
// handle points and the move area. The layers that show them are in layers.ts.
import * as turf from '@turf/turf'
import type { Feature, FeatureCollection, Point, Position } from 'geojson'
import type { Area } from '~/types/area'
import type { Grid, FramePart, HandleKind } from '~/types/map'
import { areaInWorldCoords } from '~/utils/areaShape'
import { areaHeightKm, mapSpec } from '~/utils/const'
import { pixel2lat, pixel2lng } from '~/utils/tiles'

/**
 * The area frame without grid cells (2026-12-07). Same steps as the DEM sampling (core/grid/sampleGrid.ts gridToWorld):
 * buffer the center to get the N / S / E / W distances, take them in world pixels and make the pixel-exact rectangle
 * (Web Mercator stretches north-south, the DEM is a raster), then turn it with a rotation matrix about the center
 * (clockwise-positive) and convert back to lng / lat. Every shape is a rectangle given as fractions of that one
 * (u from the west edge, v from the south edge, 0–1). Ring order bl, tl, tr, br
 */
type Box = [u0: number, v0: number, u1: number, v1: number]
const centered = (fu: number, fv = fu): Box => [(1 - fu) / 2, (1 - fv) / 2, (1 + fu) / 2, (1 + fv) / 2]

const ring = (point: (u: number, v: number) => Position, [u0, v0, u1, v1]: Box): Position[] =>
  [point(u0, v0), point(u0, v1), point(u1, v1), point(u1, v0), point(u0, v0)]

/** The area: its sides in z0 world pixels (256 px a tile) and lng / lat of a point given as fractions */
const areaFrame = (a: Area) => {
  const { width, height, centerX, centerY } = areaInWorldCoords(a.lng, a.lat, a.sizeKm, areaHeightKm(a))
  const cos = Math.cos(a.angle * Math.PI / 180)
  const sin = Math.sin(a.angle * Math.PI / 180)
  const point = (u: number, v: number): Position => {
    // Offset from the center in world pixels (y down), then the rotation
    const dx = (u - 0.5) * width
    const dy = (0.5 - v) * height
    return [
      pixel2lng(centerX + cos * dx - sin * dy, 0),
      pixel2lat(centerY + sin * dx + cos * dy, 0),
    ]
  }
  return { width, height, point }
}

/** Shapes of the area frame (mapSpec grid of the preset: the playable area as a fraction) */
export const frameGeometry = (a: Area) => {
  const { grid } = mapSpec[a.preset]
  const { point } = areaFrame(a)

  const area = turf.polygon([ring(point, [0, 0, 1, 1])])
  const playArea = grid.play ? turf.polygon([ring(point, centered(grid.play))]) : undefined
  const [bl, tl, tr, br] = [point(0, 0), point(0, 1), point(1, 1), point(1, 0)]
  const sideLines = turf.multiLineString([[bl, tl], [tl, tr], [tr, br], [br, bl]])

  const result: Grid = { gridArea: turf.featureCollection([area]), playArea, sideLines }
  return result
}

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

/** Move area of the map, a square (user decision 2026-12-07): 1/5 of the area's shorter side for every preset, and at least this
 * many screen px a side so that it stays easy to grab when zoomed out; at most 0.6 of the side, leaving the edges
 * for resizing */
const MOVE_FRACTION = 1 / 5
const MOVE_MIN_PX = 48
const MOVE_MAX_FRACTION = 0.6

export const moveArea = (s: Area, zoom: number) => {
  const { width, height, point } = areaFrame(s)
  const side = Math.min(width, height)
  // Mapbox GL draws the world 512 px wide at zoom 0: z0 world px (256 a tile) × 2^(zoom + 1)
  const screenSide = side * 2 ** (zoom + 1)
  const f = Math.min(Math.max(MOVE_FRACTION, MOVE_MIN_PX / screenSide), MOVE_MAX_FRACTION)
  return turf.polygon([ring(point, centered(f * side / width, f * side / height))])
}
