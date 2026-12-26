/**
 * Cards at every distance, chosen by their size on the screen (user, 2026-12-25): where a card would be smaller than
 * uCardMinPx, only a share of them stands, (its size / that)^2, each wider by 1 / sqrt of the share (and taller up to
 * TALL_MOST times), so that the trees cover as much as before while there are fewer cards and no card is smaller than
 * about uCardMinPx. Which ones stand goes by ranks, the same here (the cells listed) and in the shaders (the cards
 * drawn): of each cell in its block, and where fewer than one in a block stands, of each block in its group of
 * SUPER x SUPER blocks (the first cell of the block standing for it). The lists hold only the cells, and blocks, whose
 * rank can be below the share, so that listing costs about as many as stand, however far the view reaches
 */

/** Side (m) of the cells of the clumps and of the groups of trees (canopyClumps.ts) */
export const CLUMP_CELL_M = 22
/** Blocks along the side of a group of blocks (blockGrid.ts) */
export const SUPER = 8
/** Size (m) of a card of a tree, and of a group, that the share is worked out from (about the mean of their cards) */
export const SINGLE_CARD_M = 12
export const GROUP_CARD_M = 45
/** The cards left grow taller up to this many times, then only wider: no trees towering on the horizon */
export const TALL_MOST = 2
/**
 * The trees one by one grow less: wider up to this many times and taller up to this many times, so that no single tree
 * stands out large on a meadow or a ridge; the open woods far off are thinner instead (user, 2026-12-26)
 */
export const SINGLE_WIDE_MOST = 1.5
export const SINGLE_TALL_MOST = 1.15
/** Orders of the ranks, one picked for each block or group of blocks, so that the cards left do not repeat */
const VARIANTS = 8

/** The same numbers at every start */
const createRandom = (seed: number) => {
  let state = seed
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7FFFFFFF
    return state / 0x7FFFFFFF
  }
}

/** For n cells (or blocks): rank of each in each variant, and the one of each rank */
const ranksOf = (n: number, seed: number) => {
  const random = createRandom(seed)
  const rank: number[] = []
  const cell: number[] = []
  for (let v = 0; v < VARIANTS; v++) {
    const order = Array.from({ length: n }, (_, k) => k)
    for (let k = n - 1; k > 0; k--) {
      const j = Math.floor(random() * (k + 1))
      ;[order[k], order[j]] = [order[j]!, order[k]!]
    }
    const ranks = Array.from({ length: n }, () => 0)
    order.forEach((c, r) => (ranks[c] = r))
    rank.push(...ranks)
    cell.push(...order)
  }
  return { rank, cell }
}

/**
 * Cells of the blocks of the trees one by one (8 x 8 tree cells, nearTrees.ts) and of the groups (4 x 4 clump cells,
 * canopyClumps.ts); blocks of a group of blocks (SUPER x SUPER, both)
 */
export const SINGLE_RANKS = ranksOf(64, 5113)
export const GROUP_RANKS = ranksOf(16, 6007)
export const BLOCK_RANKS = ranksOf(SUPER * SUPER, 7121)

/** Variant of the block bx, by (as thinVariant of the shaders); of a group of blocks with its index + VARIANT_GROUPS */
export const thinVariant = (bx: number, by: number) => ((bx * 1103) ^ (by * 2971) ^ ((bx + by) * 397)) & (VARIANTS - 1)
export const VARIANT_GROUPS = 7919

/**
 * Share of the cards of this size (m) left this far (m) away, in blocks of n cells: pxPerM, the pixels of one m at 1 m,
 * minPx as uCardMinPx. At least one card in a group of blocks
 */
export const cardKept = (sizeM: number, away: number, pxPerM: number, minPx: number, n: number) => {
  const px = sizeM * pxPerM / Math.max(away, 1) / minPx
  return Math.min(Math.max(px * px, 1 / (n * SUPER * SUPER)), 1)
}

/** Of a block of n cells with this share left: the cells (by rank) that may stand */
export const cellsKept = (kept: number, n: number) => Math.min(Math.ceil(kept * n), n)
/** Of a group of blocks: the blocks (by rank) that may have a card */
export const blocksKept = (kept: number, n: number) => Math.min(Math.ceil(kept * n * SUPER * SUPER), SUPER * SUPER)

/** The same in GLSL, with the ranks of the blocks of both kinds and of the groups of blocks */
export const cardThinningGlsl = /* glsl */ `
/** Smallest size (px) of a card, and the pixels of one m at 1 m away at the full pixel ratio (cardThinning.ts) */
uniform float uCardMinPx;
uniform float uCardPxPerM;
const float SINGLE_CARD_M = ${SINGLE_CARD_M.toFixed(1)};
const float GROUP_CARD_M = ${GROUP_CARD_M.toFixed(1)};
const float CLUMP_CELL_M = ${CLUMP_CELL_M.toFixed(1)};
const float TALL_MOST = ${TALL_MOST.toFixed(1)};
const float SINGLE_WIDE_MOST = ${SINGLE_WIDE_MOST.toFixed(2)};
const float SINGLE_TALL_MOST = ${SINGLE_TALL_MOST.toFixed(2)};
const int SUPER = ${SUPER};
const int SINGLE_RANK[${SINGLE_RANKS.rank.length}] = int[](${SINGLE_RANKS.rank.join(', ')});
const int GROUP_RANK[${GROUP_RANKS.rank.length}] = int[](${GROUP_RANKS.rank.join(', ')});
const int BLOCK_RANK[${BLOCK_RANKS.rank.length}] = int[](${BLOCK_RANKS.rank.join(', ')});
int thinVariant(ivec2 block) {
  return ((block.x * 1103) ^ (block.y * 2971) ^ ((block.x + block.y) * 397)) & ${VARIANTS - 1};
}
/**
 * Of the card of cell c (counted from the first block) in blocks of side (8: the trees one by one, 4: the groups),
 * this far away (m), of this size (m): 0 where it does not stand, else how much it shows (it fades out over one rank as
 * the share falls); wide, tall: by how much it is wider and taller
 */
float cardThinned(ivec2 c, int side, float away, float sizeM, out float wide, out float tall) {
  int n = side * side;
  float px = sizeM * uCardPxPerM / max(away, 1.0) / uCardMinPx;
  float kept = clamp(px * px, 1.0 / float(n * SUPER * SUPER), 1.0);
  wide = inversesqrt(kept);
  tall = min(wide, TALL_MOST);
  ivec2 b = c / side;
  ivec2 l = c - b * side;
  int k = thinVariant(b) * n + l.y * side + l.x;
  float rank = float(side == 8 ? SINGLE_RANK[k] : GROUP_RANK[k]);
  if (kept * float(n) >= 1.0) return clamp(kept * float(n) - rank, 0.0, 1.0);
  // Fewer than one in a block: the first of the block, where the block's rank in its group is below the share
  if (rank > 0.5) return 0.0;
  ivec2 g = b / SUPER;
  ivec2 lb = b - g * SUPER;
  float blockRank = float(BLOCK_RANK[thinVariant(g + ivec2(${VARIANT_GROUPS})) * SUPER * SUPER + lb.y * SUPER + lb.x]);
  return clamp(kept * float(n * SUPER * SUPER) - blockRank, 0.0, 1.0);
}
`
