// Ver3 UI: state of the heightmap download (ADR 0013). Skeleton: only what other panels need to know.

const running = ref(false)

export const useDownloadSession = () => ({
  /** A download is in progress: the Map tab's Preview button is disabled meanwhile (a new preview would cancel it) */
  running: readonly(running),
})
