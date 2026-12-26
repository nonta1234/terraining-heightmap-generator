/**
 * The blocks of cells around the camera that the trees and clumps list each frame (nearTrees.ts, canopyClumps.ts): with
 * the cards out to the whole area there are hundreds of thousands of them, so their height ranges are looked up once for
 * the relief (not each frame), groups of SUPER x SUPER blocks out of view or out of reach are passed over at once, and
 * where fewer than one card in a block stands (cardThinning.ts) only the blocks of a group that may have one are visited
 */
import { Box3, type Frustum } from 'three'
import { BLOCK_RANKS, SUPER, thinVariant, VARIANT_GROUPS } from './cardThinning'
import { UNITS_PER_METER } from './materials'
import { REACH_HEIGHT_SHARE } from './forestTuning'

/** How the cards of the blocks thin out with the distance (m): their share left (cardKept), the blocks of a group that may have one (blocksKept) */
export interface BlockThinning {
  kept: (away: number) => number
  blocks: (away: number) => number
}

export class BlockGrid {
  /** Lowest and highest height (m) of each block and of each group of blocks, NaN until looked up */
  private low = new Float32Array(0)
  private high = new Float32Array(0)
  private groupLow = new Float32Array(0)
  private groupHigh = new Float32Array(0)
  private across = 0
  private groupsAcross = 0
  private key: readonly unknown[] = []
  private box = new Box3()

  /**
   * blockM: side (m) of a block; reliefMarginM: room (m) for ground between the points where a block looks up its height;
   * pad, top: how far (m) what stands on a block reaches out beyond it, and up above the ground
   */
  constructor(private blockM: number, private reliefMarginM: number, private pad: number, private top: number) {}

  /** Index of block bx, by, its height range looked up from the relief at its corners and center */
  private block(bx: number, by: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number) {
    const k = by * this.across + bx
    if (Number.isNaN(this.low[k]!)) {
      let low = Infinity
      let high = -Infinity
      const [x0, y0] = [bx * this.blockM, by * this.blockM]
      for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]] as const) {
        const x = Math.min(x0 + u * this.blockM, 2 * halfX) - halfX
        const y = Math.min(y0 + v * this.blockM, 2 * halfY) - halfY
        const z = reliefAt(x * UNITS_PER_METER, -y * UNITS_PER_METER) / UNITS_PER_METER
        low = Math.min(low, z)
        high = Math.max(high, z)
      }
      this.low[k] = low
      this.high[k] = high
    }
    return k
  }

  /** Index of group sx, sy of the blocks bx0..bx1, by0..by1 (the whole group, within the grid), its height range from theirs */
  private group(sx: number, sy: number, across: number, down: number, halfX: number, halfY: number, reliefAt: (x: number, y: number) => number) {
    const k = sy * this.groupsAcross + sx
    if (Number.isNaN(this.groupLow[k]!)) {
      let low = Infinity
      let high = -Infinity
      for (let by = sy * SUPER; by < Math.min(sy * SUPER + SUPER, down); by++) {
        for (let bx = sx * SUPER; bx < Math.min(sx * SUPER + SUPER, across); bx++) {
          const b = this.block(bx, by, halfX, halfY, reliefAt)
          low = Math.min(low, this.low[b]!)
          high = Math.max(high, this.high[b]!)
        }
      }
      this.groupLow[k] = low
      this.groupHigh[k] = high
    }
    return k
  }

  /**
   * Each block within range (m, the height counting for REACH_HEIGHT_SHARE, all of it for the cards) and in view of the camera at ex, ey, ez (m on
   * the grid: x right, y down, z up), on a grid of half size halfX, halfY (m): each(bx, by, nearest, margin) with its
   * distance (m) and the room (m) for its ground. reliefKey: whatever the relief is made of; when any of it changes the
   * heights are looked up again. thinning: for cards, so that only the blocks that may have one are visited, and what
   * stands reaches out as far as the cards have grown
   */
  /** Share of the heights the ground has now: below 1 while it sinks into 2D or rises out of it (uDisplace) */
  heightShare = 1

  forEach(frustum: Frustum, ex: number, ey: number, ez: number, halfX: number, halfY: number, range: number, reliefAt: (x: number, y: number) => number, reliefKey: readonly unknown[], thinning: BlockThinning | undefined, each: (bx: number, by: number, nearest: number, margin: number) => void) {
    const B = this.blockM
    const across = Math.floor(2 * halfX / B) + 1
    const down = Math.floor(2 * halfY / B) + 1
    if (across !== this.across || this.low.length !== across * down || reliefKey.length !== this.key.length || reliefKey.some((v, i) => v !== this.key[i])) {
      this.across = across
      this.groupsAcross = Math.ceil(across / SUPER)
      this.low = new Float32Array(across * down).fill(Number.NaN)
      this.high = new Float32Array(across * down).fill(Number.NaN)
      const groups = this.groupsAcross * Math.ceil(down / SUPER)
      this.groupLow = new Float32Array(groups).fill(Number.NaN)
      this.groupHigh = new Float32Array(groups).fill(Number.NaN)
      this.key = [...reliefKey]
    }
    const first = (e: number) => Math.max(Math.floor((e - range) / B), 0)
    const last = (e: number, n: number) => Math.min(Math.floor((e + range) / B), n - 1)
    const [bx0, bx1, by0, by1] = [first(ex), last(ex, across), first(ey), last(ey, down)]
    // The cards by their true distance (their size on the screen); the models by their range, the height counting less
    const share = thinning ? 1 : REACH_HEIGHT_SHARE
    const near = (lo: number, hi: number, x0: number, y0: number, side: number, margin: number) => {
      const dx = Math.max(x0 - ex, ex - x0 - side, 0)
      const dy = Math.max(y0 - ey, ey - y0 - side, 0)
      const dz = Math.max(lo - margin - ez, ez - hi - margin, 0) * share
      return Math.sqrt(dx * dx + dy * dy + dz * dz)
    }
    const seen = (lo: number, hi: number, x0: number, y0: number, side: number, margin: number, grown: number) => {
      const pad = this.pad * grown
      this.box.min.set(x0 - halfX - pad, lo - margin, y0 - halfY - pad).multiplyScalar(UNITS_PER_METER)
      this.box.max.set(x0 + side - halfX + pad, hi + margin + this.top * Math.min(grown, 2), y0 + side - halfY + pad).multiplyScalar(UNITS_PER_METER)
      return frustum.intersectsBox(this.box)
    }
    const visit = (bx: number, by: number) => {
      const k = by * this.across + bx
      const [l, h] = [this.low[k]! * this.heightShare, this.high[k]! * this.heightShare]
      // More room where the ground is rough
      const margin = this.reliefMarginM + (h - l) / 2
      const nearest = near(l, h, bx * B, by * B, B, margin)
      if (nearest > range || !seen(l, h, bx * B, by * B, B, margin, thinning ? 1 / Math.sqrt(thinning.kept(nearest)) : 1)) return
      each(bx, by, nearest, margin)
    }
    for (let sy = Math.floor(by0 / SUPER); sy <= Math.floor(by1 / SUPER); sy++) {
      for (let sx = Math.floor(bx0 / SUPER); sx <= Math.floor(bx1 / SUPER); sx++) {
        // The group first, from the height ranges of its blocks: far enough or out of view, all of them are
        const side = SUPER * B
        const [x0, y0] = [sx * side, sy * side]
        const fx = Math.max(x0 - ex, ex - x0 - side, 0)
        const fy = Math.max(y0 - ey, ey - y0 - side, 0)
        if (fx * fx + fy * fy > range * range) continue
        const g = this.group(sx, sy, across, down, halfX, halfY, reliefAt)
        const [lo, hi] = [this.groupLow[g]! * this.heightShare, this.groupHigh[g]! * this.heightShare]
        const groupMargin = this.reliefMarginM + (hi - lo) / 2
        const groupNearest = near(lo, hi, x0, y0, side, groupMargin)
        if (groupNearest > range || !seen(lo, hi, x0, y0, side, groupMargin, thinning ? 1 / Math.sqrt(thinning.kept(groupNearest)) : 1)) continue
        const [cx0, cx1] = [Math.max(sx * SUPER, bx0), Math.min(sx * SUPER + SUPER - 1, bx1)]
        const [cy0, cy1] = [Math.max(sy * SUPER, by0), Math.min(sy * SUPER + SUPER - 1, by1)]
        const blocks = thinning ? thinning.blocks(groupNearest) : SUPER * SUPER
        if (blocks >= SUPER * SUPER) {
          for (let by = cy0; by <= cy1; by++) {
            for (let bx = cx0; bx <= cx1; bx++) visit(bx, by)
          }
          continue
        }
        // Only the blocks whose rank in the group is below the share (cardThinned of the shaders)
        const variant = thinVariant(sx + VARIANT_GROUPS, sy + VARIANT_GROUPS) * SUPER * SUPER
        for (let r = 0; r < blocks; r++) {
          const k = BLOCK_RANKS.cell[variant + r]!
          const bx = sx * SUPER + k % SUPER
          const by = sy * SUPER + Math.floor(k / SUPER)
          if (bx < cx0 || bx > cx1 || by < cy0 || by > cy1) continue
          visit(bx, by)
        }
      }
    }
  }
}
