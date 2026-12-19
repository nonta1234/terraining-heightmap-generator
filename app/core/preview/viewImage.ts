/**
 * The preview as a picture: the drawn view with the credits of its data in the lower right corner, as the map images
 * have them
 */

/** The single credits of several sources, each once; OpenStreetMap last */
export const joinCredits = (credits: readonly string[]) => {
  const all = [...new Set(credits.flatMap(c => c.split(/ (?=©)/)))]
  const osm = all.filter(c => c.includes('OpenStreetMap'))
  return [...all.filter(c => !osm.includes(c)), ...osm]
}

/** Draws the credits; scale: pixels of the canvas per CSS pixel. They go on in a line above where the picture is narrow */
export const drawCredits = (ctx: CanvasRenderingContext2D, credits: readonly string[], scale: number) => {
  const { width, height } = ctx.canvas
  const pad = 5 * scale
  const lineHeight = 15 * scale
  ctx.font = `${11 * scale}px "Helvetica Neue", Arial, Helvetica, sans-serif`
  const lines: string[] = []
  for (const c of credits) {
    const longer = lines.length ? `${lines.at(-1)} ${c}` : c
    if (lines.length && ctx.measureText(longer).width <= width - 2 * pad) lines[lines.length - 1] = longer
    else lines.push(c)
  }
  if (!lines.length) return
  const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 2 * pad
  const h = lines.length * lineHeight + 2 * scale
  ctx.fillStyle = 'rgb(255 255 255 / 50%)'
  ctx.fillRect(width - w, height - h, w, h)
  ctx.fillStyle = 'rgb(0 0 0 / 75%)'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  lines.forEach((l, i) => ctx.fillText(l, width - pad, height - h + scale + (i + 0.5) * lineHeight))
}

export const canvasToPng = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob(b => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), 'image/png')
})
