/**
 * Color of the shallow sea by latitude, for the realistic colors only: turquoise over white sand toward the tropics,
 * a grayer blue-green and darker sand toward the poles. A rough guess: clear and muddy seas of the same latitude look alike
 */
const WARM_LAT = 24
const COLD_LAT = 46

/** 1 up to WARM_LAT, 0 from COLD_LAT on, smooth between them */
export const seaWarmth = (lat: number) => {
  const t = Math.min(Math.max((COLD_LAT - Math.abs(lat)) / (COLD_LAT - WARM_LAT), 0), 1)
  return t * t * (3 - 2 * t)
}
