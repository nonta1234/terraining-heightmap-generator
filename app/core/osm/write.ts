// The .osm written for the output square (frame.ts): the ways cut to the square (clip.ts), their nodes moved to the
// coordinates a linear reading of <bounds> puts in place, and <bounds> itself. OSM 0.6 XML, tags and shape only.
// New nodes on the edge and the extra parts of a cut way get negative ids (OSM's convention for new objects)

import { clipWay } from './clip'
import { boundsOf, lngLatOfUv, uvMapper, type OsmFrame } from './frame'
import type { OsmJsonElement, OsmJsonNode, OsmJsonWay } from './overpass'

export interface OsmOutput {
  /** XML in parts (a large area is many MB) */
  parts: string[]
  ways: number
  nodes: number
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' })[c]!)
const f7 = (v: number) => v.toFixed(7)

const tagsXml = (tags: Record<string, string> | undefined, indent: string) => tags
  ? Object.entries(tags).map(([k, v]) => `${indent}<tag k="${esc(k)}" v="${esc(v)}"/>\n`).join('')
  : ''

export const writeOsm = (elements: OsmJsonElement[], frame: OsmFrame): OsmOutput => {
  const nodes = new Map<number, OsmJsonNode>()
  const ways = new Map<number, OsmJsonWay>()
  // Split queries return shared elements more than once
  for (const e of elements) {
    if (e.type === 'node') nodes.set(e.id, e)
    else if (e.type === 'way') ways.set(e.id, e)
  }
  const toUv = uvMapper(frame)
  const bounds = boundsOf(frame)
  const uvCache = new Map<number, [number, number]>()
  const uv = (id: number) => {
    let p = uvCache.get(id)
    if (!p) {
      const n = nodes.get(id)
      // A node missing from the answer: clipWay drops its segments
      p = n ? toUv(n.lon, n.lat) : [Number.NaN, Number.NaN]
      uvCache.set(id, p)
    }
    return p
  }

  let newNode = 0
  let newWay = 0
  const usedNodes = new Set<number>()
  const extraNodes: string[] = []
  const wayXml: string[] = []
  for (const w of ways.values()) {
    clipWay(w.nodes, uv).forEach((piece, k) => {
      const refs = piece.map((q) => {
        if ('id' in q) {
          usedNodes.add(q.id)
          return q.id
        }
        const id = --newNode
        const [lon, lat] = lngLatOfUv(bounds, q.u, q.v)
        extraNodes.push(`  <node id="${id}" lat="${f7(lat)}" lon="${f7(lon)}"/>\n`)
        return id
      })
      const id = k === 0 ? w.id : --newWay
      wayXml.push(`  <way id="${id}">\n${refs.map(r => `    <nd ref="${r}"/>\n`).join('')}${tagsXml(w.tags, '    ')}  </way>\n`)
    })
  }

  const nodeXml: string[] = []
  for (const id of usedNodes) {
    const n = nodes.get(id)!
    const [u, v] = uv(id)
    const [lon, lat] = lngLatOfUv(bounds, u, v)
    const tags = tagsXml(n.tags, '    ')
    nodeXml.push(tags
      ? `  <node id="${id}" lat="${f7(lat)}" lon="${f7(lon)}">\n${tags}  </node>\n`
      : `  <node id="${id}" lat="${f7(lat)}" lon="${f7(lon)}"/>\n`)
  }

  const head = '<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="Terraining">\n'
    + `  <bounds minlat="${f7(bounds.south)}" minlon="${f7(bounds.west)}" maxlat="${f7(bounds.north)}" maxlon="${f7(bounds.east)}"/>\n`
  return {
    parts: [head, ...nodeXml, ...extraNodes, ...wayXml, '</osm>\n'],
    ways: wayXml.length,
    nodes: nodeXml.length + extraNodes.length,
  }
}
