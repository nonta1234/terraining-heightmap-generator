/**
 * LRU of decoded tiles bounded by bytes (ADR 0010 §4, ADR 0012 §3).
 * Shared by previews so that moving the range or pressing Preview again reuses tiles.
 */
export class TileCache {
  private map = new Map<string, Float32Array>()
  private bytes = 0

  constructor(private maxBytes: number) {}

  public get(key: string): Float32Array | undefined {
    const value = this.map.get(key)
    if (value) {
      // Refresh recency
      this.map.delete(key)
      this.map.set(key, value)
    }
    return value
  }

  public set(key: string, value: Float32Array) {
    const old = this.map.get(key)
    if (old) {
      this.bytes -= old.byteLength
      this.map.delete(key)
    }
    this.map.set(key, value)
    this.bytes += value.byteLength
    while (this.bytes > this.maxBytes && this.map.size > 1) {
      const oldestKey = this.map.keys().next().value as string
      this.bytes -= this.map.get(oldestKey)!.byteLength
      this.map.delete(oldestKey)
    }
  }

  public clear() {
    this.map.clear()
    this.bytes = 0
  }
}
