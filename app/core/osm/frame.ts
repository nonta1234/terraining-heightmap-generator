// OSM coordinates fitted to the heightmap's area (ADR 0016, user point 2026-12-01). The DEM is a rectangle of
// square pixels on Web Mercator (areaInWorldCoords), turned about its center (gridToWorld). Real latitudes are not linear in
// Mercator y, so a reader that maps <bounds> linearly onto the map would put the roads off by up to tens of meters
// (about 38 m across 57 km at 35°). Each point is therefore taken to its place (u, v) in the output (0–1, from
// the top left, rotation undone on the Mercator plane as the DEM does) and written back as the latitude and longitude
// that a linear reading of <bounds> turns into (u, v):
//   lng' = west + u · (east − west), lat' = north − v · (north − south)
// with west / east / north / south the sides of the unrotated area (written as <bounds>)

import type { OsmFrame } from '~/types/osm'

interface OsmBounds {
  west: number
  east: number
  north: number
  south: number
}

const mercX = (lng: number) => (lng + 180) / 360
const mercY = (lat: number) => {
  const s = Math.sin(lat * Math.PI / 180)
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
}
const lngOf = (x: number) => x * 360 - 180
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI

export const boundsOf = (f: OsmFrame): OsmBounds => ({
  west: lngOf(f.cx - f.halfW),
  east: lngOf(f.cx + f.halfW),
  north: latOf(f.cy - f.halfH),
  south: latOf(f.cy + f.halfH),
})

/**
 * Output position of a point: the world offset from the center turned into the image (gridToWorld maps image
 * offsets d to world offsets M·d, M = [[cos, sin], [−sin, cos]] with θ = −angle; this is Mᵀ)
 */
export const uvMapper = (f: OsmFrame) => {
  const t = -f.angle * Math.PI / 180
  const cos = Math.cos(t)
  const sin = Math.sin(t)
  return (lng: number, lat: number): [number, number] => {
    // Across the antimeridian: the nearer copy of the point
    let wx = mercX(lng) - f.cx
    wx -= Math.round(wx)
    const wy = mercY(lat) - f.cy
    return [
      (cos * wx - sin * wy + f.halfW) / (f.halfW * 2),
      (sin * wx + cos * wy + f.halfH) / (f.halfH * 2),
    ]
  }
}

/** Latitude and longitude written for (u, v): a linear reading of the bounds gives (u, v) back */
export const lngLatOfUv = (b: OsmBounds, u: number, v: number): [number, number] => [
  b.west + u * (b.east - b.west),
  b.north - v * (b.north - b.south),
]

/**
 * Box to query (degrees): around the rotated area, with a margin so that the ways crossing the edge come with the
 * nodes beyond it (Overpass returns the whole way once one node is inside). Across the antimeridian west < −180 or
 * east > 180: split it with boxesInRange before querying
 */
export const queryBox = (f: OsmFrame, margin = 0.02) => {
  const t = f.angle * Math.PI / 180
  const c = Math.abs(Math.cos(t))
  const s = Math.abs(Math.sin(t))
  const reachX = (f.halfW * c + f.halfH * s) * (1 + margin)
  const reachY = (f.halfW * s + f.halfH * c) * (1 + margin)
  return {
    west: lngOf(f.cx - reachX),
    east: lngOf(f.cx + reachX),
    north: latOf(Math.max(0, f.cy - reachY)),
    south: latOf(Math.min(1, f.cy + reachY)),
  }
}

/**
 * The query box as boxes within −180…180: itself, or its two parts on each side of the antimeridian. Overpass documents
 * no longitudes beyond ±180 (and a west > east box only for the bbox filter, not for the global [bbox:…] the query
 * uses), so only plain boxes are sent
 */
export const boxesInRange = (b: { west: number, east: number, north: number, south: number }) => {
  if (b.west < -180) return [{ ...b, west: b.west + 360, east: 180 }, { ...b, west: -180 }]
  if (b.east > 180) return [{ ...b, east: 180 }, { ...b, west: -180, east: b.east - 360 }]
  return [b]
}
