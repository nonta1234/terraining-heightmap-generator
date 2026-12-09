// Ask before leaving the page (closing the tab, reloading, going elsewhere) while a download runs or a file of the
// Download tab is not saved yet: both are lost with the page (the files are only listed in memory, OPFS is cleared by
// the next DL). The browser shows its own message; the listener is there only while something would be lost

export const useLeaveGuard = () => {
  const dl = useDownloadSession()
  const mi = useMapImageSession()
  const osm = useOsmSession()
  const atRisk = computed(() =>
    dl.running.value || mi.running.value || osm.running.value
    || dl.unsaved.value.length > 0 || !!mi.unsaved.value || !!osm.unsaved.value)

  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    e.preventDefault()
    // Older Chrome / Edge still need returnValue set
    e.returnValue = ''
  }
  watch(atRisk, (risk) => {
    if (risk) window.addEventListener('beforeunload', onBeforeUnload)
    else window.removeEventListener('beforeunload', onBeforeUnload)
  }, { immediate: true })
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))
}
