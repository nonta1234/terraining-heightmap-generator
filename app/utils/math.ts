/** GLSL smoothstep: the clamped Hermite from 0 at e0 to 1 at e1 */
export const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1)
  return t * t * (3 - 2 * t)
}
