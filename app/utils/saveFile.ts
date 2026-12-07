// Save a file under a name the user can change: the save dialog on Chrome / Edge (showSaveFilePicker), a download with
// the suggested name elsewhere (Firefox / Safari ask or use their download folder, by their own setting).
// The dialog needs a user gesture: call it from a click

export interface SaveFileType {
  description: string
  /** MIME type to extensions, e.g. { 'image/png': ['.png'] } */
  accept: Record<string, string[]>
}

type Picker = (o: { suggestedName: string, types?: SaveFileType[] }) => Promise<FileSystemFileHandle>

/** false when the user closed the dialog */
export const saveFile = async (name: string, blob: Blob, type?: SaveFileType): Promise<boolean> => {
  const picker = (window as unknown as { showSaveFilePicker?: Picker }).showSaveFilePicker
  if (!picker) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    a.click()
    // Later: Firefox starts the download after the click returns; a large file is read from the blob meanwhile
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return true
  }
  try {
    const handle = await picker.call(window, { suggestedName: name, types: type ? [type] : undefined })
    const w = await handle.createWritable()
    // A File from OPFS streams in without being held in memory
    await blob.stream().pipeTo(w)
    return true
  } catch (error) {
    if ((error as Error).name === 'AbortError') return false
    throw error
  }
}
