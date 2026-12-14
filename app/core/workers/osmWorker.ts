// OSM data (ADR 0016): roads and railways from Overpass around the output square, one query at a time (a wide area
// in parts), then cut and moved to fit the heightmap's square (frame.ts) and written as .osm

import * as Comlink from 'comlink'
import { boxesInRange, queryBox } from '~/core/osm/frame'
import { buildQuery, runQuery, splitBox } from '~/core/osm/overpass'
import { writeOsm } from '~/core/osm/write'
import type { OsmJob, OsmJsonElement, OsmProgress, OsmResult } from '~/types/osm'
import type { OsmWorkerApi } from '~/types/workers'

let controller: AbortController | undefined

const api: OsmWorkerApi = {
  async make(job: OsmJob, onProgress?: (p: OsmProgress) => void): Promise<OsmResult> {
    controller?.abort()
    const ctl = new AbortController()
    controller = ctl
    const t0 = performance.now()
    try {
      // Each side of the antimeridian is queried on its own (boxesInRange), each in parts
      const boxes = boxesInRange(queryBox(job.frame)).flatMap(b => splitBox(b))
      const elements: OsmJsonElement[] = []
      for (let i = 0; i < boxes.length; i++) {
        onProgress?.({ phase: 'querying', done: i, total: boxes.length })
        const part = await runQuery(buildQuery(boxes[i]!, job.excludePaths), ctl.signal, job.endpoints, (_endpoint, wait) => {
          onProgress?.({ phase: 'waiting', done: i, total: boxes.length, wait })
        })
        for (const e of part) elements.push(e)
      }
      onProgress?.({ phase: 'writing', done: boxes.length, total: boxes.length })
      const out = writeOsm(elements, job.frame)
      return {
        blob: new Blob(out.parts, { type: 'application/xml' }),
        ways: out.ways,
        nodes: out.nodes,
        ms: performance.now() - t0,
      }
    } finally {
      if (controller === ctl) controller = undefined
    }
  },

  cancel() {
    controller?.abort()
  },
}


Comlink.expose(api)
