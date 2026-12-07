export const lng2pixel = (lng: number, zoom: number, pixelsPerTile = 256) => {
  return (2 ** (zoom + Math.log2(pixelsPerTile / 2))) * (lng / 180 + 1)
}

export const lat2pixel = (lat: number, zoom: number, pixelsPerTile = 256) => {
  return ((2 ** (zoom + Math.log2(pixelsPerTile / 2))) / Math.PI)
    * (Math.PI - Math.atanh(Math.sin(Math.PI * lat / 180)))
}

export const pixel2lng = (x: number, zoom: number, pixelsPerTile = 256) => {
  return 180 * (x / (2 ** (zoom + Math.log2(pixelsPerTile / 2))) - 1)
}

export const pixel2lat = (y: number, zoom: number, pixelsPerTile = 256) => {
  return (180 / Math.PI)
    * Math.asin(Math.tanh(Math.PI - (Math.PI * y / (2 ** (zoom + Math.log2(pixelsPerTile / 2))))))
}
