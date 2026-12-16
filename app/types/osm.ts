// OSM data export (ADR 0016): the Overpass answer, the frame and the worker's job, progress and result

/** The area in world units (Web Mercator, 0–1 from the top left of the world) */
export interface OsmFrame {
  cx: number
  cy: number
  /** Half the width and height */
  halfW: number
  halfH: number
  /** Clockwise rotation (deg) */
  angle: number
}

export interface OsmJsonNode {
  type: 'node'
  id: number
  lat: number
  lon: number
  tags?: Record<string, string>
}

export interface OsmJsonWay {
  type: 'way'
  id: number
  nodes: number[]
  tags?: Record<string, string>
}

export type OsmJsonElement = OsmJsonNode | OsmJsonWay

export interface OsmJob {
  frame: OsmFrame
  excludePaths: boolean
  /** Overpass interpreter endpoints, tried in order */
  endpoints: string[]
}

export interface OsmProgress {
  phase: 'querying' | 'waiting' | 'writing'
  /** Query parts done / all */
  done: number
  total: number
  /** Seconds waited for a free slot (phase waiting) */
  wait?: number
}

export interface OsmResult {
  blob: Blob
  ways: number
  nodes: number
  ms: number
}
