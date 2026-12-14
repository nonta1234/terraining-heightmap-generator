// Project file (ADR 0022): what a project holds

import type { EffectParams, ErosionParams } from './effects'
import type { DepthPoint, PointRange, SeabedDetailLevel, WaterStageParams } from './water'
import type { MapImageSource, SizingMode } from './mapImage'
import type { Area, HeightConversion } from './area'
import type { HeightmapFormat } from './dl'

export interface ProjectPipeline {
  effects: EffectParams
  erosion: ErosionParams
  waterStage: WaterStageParams
  water: { thinWater: boolean, waterLines: boolean, lineWidth: number, seabedDetail: SeabedDetailLevel, seabedNoise: SeabedDetailLevel }
  correction: { enabled: boolean, points: DepthPoint[], contours: boolean }
  /** Range the depth points belong to (the last Preview's), so the next Preview can carry them over (ADR 0007 §4) */
  pointsRange?: PointRange
}

/** Choices of the Download tab (user decision 2026-12-07: kept with the project) */
export interface ProjectExports {
  heightmap: { format: HeightmapFormat }
  mapImage: {
    source: MapImageSource
    style: string
    zoomMode: SizingMode
    zoom: number
    sizeMode: SizingMode
    size: number
    fullArea: boolean
  }
  osm: { excludePaths: boolean }
}

/** The whole project as one value: the last project in localStorage and the file hold it as is */
export interface ProjectValue {
  area: Area
  heightConversion: HeightConversion
  pipeline: ProjectPipeline
  exports: ProjectExports
}
