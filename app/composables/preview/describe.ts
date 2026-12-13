// Status bar text of a failed Preview step (pure function)

/**
 * User-facing text for a failed Preview step, short enough for the one-line status bar (the full text is its
 * tooltip): what went wrong and what to do. `part` names the step for the water and the seabed (the terrain is
 * already named by "Preview failed"); `service` is who answered the requests; `keyless`: the service takes no key, so a
 * refusal is not about one
 */
export const describe = (e: unknown, service: string, part?: string, keyless = false) => {
  const m = (e as Error).message ?? String(e)
  const prefix = part ? `${part}: ` : ''
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid key/i.test(m)) {
    return keyless
      ? `${prefix}${service} refused the request. Try again later, or pick another terrain source.`
      : `${prefix}${service} refused the API key. Check it in Settings.`
  }
  if (/maximum texture size/i.test(m)) return 'Preview resolution too high for this device. Lower it in Settings.'
  if (/float textures/i.test(m)) return m
  if (/memory|allocation/i.test(m)) return `${prefix}Not enough memory. Lower the preview resolution in Settings.`
  if (/no elevation data|failed to fetch|network|timed? ?out|\b(429|5\d\d)\b/i.test(m)) return `${prefix}No data from ${service}. Check the connection and press Preview again.`
  return `${prefix}${m}`
}
