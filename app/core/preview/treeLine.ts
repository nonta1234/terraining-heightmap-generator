/**
 * Rough height of the tree line by latitude (degrees, m), for the realistic colors only. North of the polar tree line
 * (about 70°) it lies under the sea level, so that no trees grow there, and the snow line comes down to about 700 m
 */
const TREE_LINES = [
  [25, 3800],
  [35, 2600],
  [47, 1950],
  [60, 1000],
  [70, 100],
  [72, -300],
] as const

/**
 * How far (m) the tree line rises in a dry land at most: the table is for a wet climate, and the forest of dry
 * mountains goes higher (the Great Basin, the Atlas). The snow line follows, as in the shaders
 */
const ARID_RISE_M = 600
/** Share of desert and scrub in the area (LandCoverResult.aridity) from which it starts to rise, and where it is full */
const ARID_FROM = 0.1
const ARID_FULL = 0.5

/** How dry the area is, 0..1, from its share of desert and scrub */
export const aridityWeight = (aridity: number) => {
  const t = Math.min(Math.max((aridity - ARID_FROM) / (ARID_FULL - ARID_FROM), 0), 1)
  return t * t * (3 - 2 * t)
}

/** Rise (m) of the tree line for the dryness of the area */
export const treeLineRise = (aridity: number) => ARID_RISE_M * aridityWeight(aridity)

/** Height (m) of the tree line at a latitude, linear between the entries and constant beyond them */
export const treeLineAt = (lat: number) => {
  const a = Math.abs(lat)
  let [prevLat, prevHeight]: readonly [number, number] = TREE_LINES[0]
  if (a <= prevLat) return prevHeight
  for (const [nextLat, nextHeight] of TREE_LINES) {
    if (a <= nextLat) return prevHeight + (nextHeight - prevHeight) * (a - prevLat) / (nextLat - prevLat)
    prevLat = nextLat
    prevHeight = nextHeight
  }
  return prevHeight
}
