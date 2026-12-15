/** Rough height of the tree line by latitude (degrees, m), for the realistic colors only */
const TREE_LINES = [
  [25, 3800],
  [35, 2600],
  [47, 1950],
  [60, 1000],
  [70, 100],
] as const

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
