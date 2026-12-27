/** Most mesh segments along the longer side in 3D; details beyond them come from the fragment shader (ADR 0008) */
export const MAX_SEGMENTS = 2048

/** Sample (0 .. n - 1) under vertex k of the 3D mesh along a side of n samples; the shaders do the same (meshSample in shaders.ts) */
export const meshSample = (k: number, segments: number, n: number) => Math.floor(k * (n - 1) / segments + 0.499)
