// Preview history: what is kept of each Preview that came to the end
import { z } from 'zod'
import { areaSchema } from './area'

const share = z.number().min(0).max(1)

export const historyEntrySchema = z.object({
  /** When the Preview came to the end (ms since the epoch); also the entry's id */
  at: z.number(),
  /** The area and its sources as they were previewed, enough to go back to it */
  area: areaSchema,
  /** The map with the area frame as a small JPEG (data URL); missing when the map could not be drawn */
  image: z.string().startsWith('data:image/').optional(),
  /** Lowest and highest height (m) of the fetched terrain, before the Modify stages */
  range: z.object({ min: z.number(), max: z.number() }),
  /** Water and flat to steep land of the fetched terrain (0..1), in the playable area where the preset has one; missing without water data */
  shares: z.object({ water: share, flat: share, hilly: share, steep: share }).optional(),
})
export type HistoryEntry = z.infer<typeof historyEntrySchema>
