/** Work of one DL chunk, sent from the fetch coordinator to a chunk worker (ADR 0009 / 0010) */
import type { ChunkTask } from '~/types/dl'

export const chunkTaskBuffers = (t: ChunkTask): ArrayBuffer[] => [
  t.dem.data.buffer,
  ...(t.bathymetry ? [t.bathymetry.data.buffer] : []),
  ...(t.level ? [t.level.level.buffer, t.level.path.buffer, t.level.half.buffer] : []),
  ...Object.values(t.water).map(a => (a as Float32Array | Uint8Array).buffer),
] as ArrayBuffer[]
