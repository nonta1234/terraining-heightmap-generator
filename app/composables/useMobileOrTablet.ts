/**
 * Phone or tablet, for the DL memory assumption (app/core/dl/budget.ts). useDevice judges by the user agent only, and
 * iPadOS Safari presents itself as a Mac by default, so a Mac with touch is taken as a tablet too.
 * Client only (navigator.maxTouchPoints); the DL runs in the browser anyway
 */
export const useMobileOrTablet = () => {
  const device = useDevice()
  return () => device.isMobileOrTablet || (device.isMacOS && import.meta.client && navigator.maxTouchPoints > 1)
}
