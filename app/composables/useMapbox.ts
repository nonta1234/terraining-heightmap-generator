// The map: the facade the components use; the pieces are in map/: state.ts (the Map and the frame shapes), instance.ts
// (making the map), sync.ts (the area to the map), interaction.ts (the frame drags), frame.ts (shapes), layers.ts
// (what the map draws), controls/ (the buttons)

export { useMapbox } from './map/state'
export { getGridAngle, setGrid, wrapAngle } from './map/sync'
