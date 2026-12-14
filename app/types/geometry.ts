// Plane geometry shared by the grid, the water and the map frame

/** A point in pixels (world or tile pixels, as the user says) */
export type Pt = { x: number, y: number }

/** The four corners of a rotated area and its center, in world pixels (utils/getExtent.ts) */
export type Extent = {
  topleft: Pt
  topright: Pt
  bottomleft: Pt
  bottomright: Pt
  centerX: number
  centerY: number
}
