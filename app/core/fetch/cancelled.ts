// The cancel of a fetch (scheduler.ts re-exports it). Its own module so that connections.ts, which the scheduler
// imports, need not import the scheduler back

export class CancelledError extends Error {
  constructor() {
    super('Cancelled')
    this.name = 'CancelledError'
  }
}

/** By name: an error that came through Comlink is a plain Error with the name kept */
export const isCancelled = (e: unknown) => (e as Error | undefined)?.name === 'CancelledError'
