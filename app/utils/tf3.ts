// Maps of Transport Fever 3: the size and ratio chosen in the game set the pixels of its heightmap, 4 m apart with the
// first and last ones on the edges (wiki.transportfever3.com, "Map sizes"). The project keeps only the resolutions; the
// size and ratio are read back from them, so they can never disagree

export const TF3_SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Very Large', 'Huge', 'Megalomaniac', 'Gigantomaniac'] as const
export type Tf3Size = typeof TF3_SIZES[number]
export const TF3_RATIOS = ['1:1', '1:2', '1:3', '1:4', '1:5'] as const
export type Tf3Ratio = typeof TF3_RATIOS[number]

const METERS_PER_PIXEL = 4

/**
 * [width, height] in km, in the order of TF3_RATIOS. The pixels are worked out from these: the wiki's own table of pixels
 * says the same but for Medium 1:4 (1537 x 6145 px, which is not 5.632 x 22.528 km), taken for a mistake there (user
 * decision 2026-12-29). Tiny 1:3 and 1:4 are the same map in both tables. Tiny, Huge and the two above it are
 * experimental in the game
 */
const TF3_KM: Record<Tf3Size, readonly (readonly [number, number])[]> = {
  'Tiny': [[4.096, 4.096], [2.560, 5.120], [2.048, 6.144], [2.048, 6.144], [1.536, 7.680]],
  'Small': [[8.192, 8.192], [5.632, 11.264], [4.608, 13.824], [4.096, 16.384], [3.584, 17.920]],
  'Medium': [[11.264, 11.264], [8.192, 16.384], [6.656, 19.968], [5.632, 22.528], [5.120, 25.600]],
  'Large': [[14.336, 14.336], [10.240, 20.480], [8.192, 24.576], [7.168, 28.672], [6.144, 32.256]],
  'Very Large': [[16.384, 16.384], [11.264, 22.528], [9.216, 27.648], [8.192, 32.768], [7.168, 35.840]],
  'Huge': [[20.480, 20.480], [14.336, 28.672], [11.776, 35.328], [10.240, 40.960], [8.704, 43.520]],
  'Megalomaniac': [[24.576, 24.576], [16.896, 33.792], [13.824, 41.472], [12.288, 49.152], [10.752, 53.760]],
  'Gigantomaniac': [[28.672, 28.672], [20.480, 40.960], [16.384, 49.152], [14.336, 57.344], [12.800, 64.000]],
}

export interface Tf3Shape { size: Tf3Size, ratio: Tf3Ratio, w: number, h: number }

const pixelsOf = (km: number) => Math.round(km * 1000 / METERS_PER_PIXEL) + 1

const SHAPES: Tf3Shape[] = TF3_SIZES.flatMap(size =>
  TF3_KM[size].map(([w, h], i) => ({ size, ratio: TF3_RATIOS[i]!, w: pixelsOf(w), h: pixelsOf(h) })))

/** The map of a size and ratio */
export const tf3ShapeOf = (size: Tf3Size, ratio: Tf3Ratio) => SHAPES.find(s => s.size === size && s.ratio === ratio)!

/** The first map */
export const TF3_DEFAULT = tf3ShapeOf('Small', '1:1')

/** The map with the resolutions nearest to these (the same ones for a TF3 area) */
export const nearestTf3Shape = (w: number, h: number): Tf3Shape => {
  const distance = (s: Tf3Shape) => Math.abs(s.w - w) + Math.abs(s.h - h)
  return SHAPES.reduce((best, s) => (distance(s) < distance(best) ? s : best), TF3_DEFAULT)
}

/** Width (km) of a map in the game */
export const tf3WidthKm = (w: number) => (w - 1) * METERS_PER_PIXEL / 1000
