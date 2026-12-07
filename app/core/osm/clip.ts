// Ways cut to the output square in (u, v) space (0–1). A way that leaves and comes back becomes several ways; where it
// crosses the edge a new node is made. Nodes outside are dropped with the parts outside

/** A point of a cut way: a node of the input, or a new node on the edge */
export type ClipPoint = { id: number } | { u: number, v: number }

/** Part [t0, t1] of the segment p → q inside the unit square (Liang–Barsky), or undefined */
export const clipSegment = (pu: number, pv: number, qu: number, qv: number): [number, number] | undefined => {
  let t0 = 0
  let t1 = 1
  const du = qu - pu
  const dv = qv - pv
  for (const [p, q] of [[-du, pu], [du, 1 - pu], [-dv, pv], [dv, 1 - pv]] as const) {
    if (p === 0) {
      if (q < 0) return undefined
      continue
    }
    const r = q / p
    if (p < 0) {
      if (r > t1) return undefined
      if (r > t0) t0 = r
    } else {
      if (r < t0) return undefined
      if (r < t1) t1 = r
    }
  }
  return t1 - t0 > 1e-12 ? [t0, t1] : undefined
}

/** The parts of a way (node ids with their (u, v)) inside the square, each with at least two points */
export const clipWay = (ids: number[], uv: (id: number) => [number, number]): ClipPoint[][] => {
  const parts: ClipPoint[][] = []
  let cur: ClipPoint[] = []
  const flush = () => {
    if (cur.length >= 2) parts.push(cur)
    cur = []
  }
  for (let i = 0; i + 1 < ids.length; i++) {
    const [pu, pv] = uv(ids[i]!)
    const [qu, qv] = uv(ids[i + 1]!)
    // A node without coordinates (not in the answer) breaks the way there
    const r = Number.isFinite(pu + pv + qu + qv) ? clipSegment(pu, pv, qu, qv) : undefined
    if (!r) {
      flush()
      continue
    }
    const [t0, t1] = r
    if (t0 > 0 || !cur.length) {
      flush()
      cur.push(t0 > 0 ? { u: pu + t0 * (qu - pu), v: pv + t0 * (qv - pv) } : { id: ids[i]! })
    }
    cur.push(t1 < 1 ? { u: pu + t1 * (qu - pu), v: pv + t1 * (qv - pv) } : { id: ids[i + 1]! })
    if (t1 < 1) flush()
  }
  flush()
  return parts
}
