// The key check (core/sources/keyCheck.ts) with its settled answers kept reactive, so the Map tab can warn about a key
// the Settings tab found refused. Only keys checked in this page are known (nothing is asked at start)

import { checkKey } from '~/core/sources/keyCheck'
import type { KeyCheck, KeyService } from '~/types/sources'

const known = reactive(new Map<string, KeyCheck>())

export const useKeyCheck = () => {
  /** Ask (once per key in this page, see checkKey) and keep the answer */
  const check = async (service: KeyService, key: string) => {
    const answer = await checkKey(service, key)
    if (answer !== 'unknown') known.set(`${service}:${key}`, answer)
    return answer
  }
  /** The answer already found for a key, without asking (undefined: not checked in this page, or no answer) */
  const knownAnswer = (service: KeyService, key: string): KeyCheck | undefined => known.get(`${service}:${key}`)
  return { check, knownAnswer }
}
