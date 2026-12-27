/** Lets people choose files on their device. Empty if they changed their mind. */
export function pickFiles(options: {
  /** Such as ".zip". */
  accept?: string
  multiple?: boolean
  folder?: boolean
}): Promise<File[]> {
  const input = document.createElement("input")
  input.type = "file"
  input.accept = options.accept ?? ""
  input.multiple = options.multiple ?? false
  input.webkitdirectory = options.folder ?? false
  // Outside the page, some browsers forget the element before the answer.
  input.hidden = true
  document.body.append(input)
  return new Promise<File[]>((resolve) => {
    input.onchange = () => resolve([...(input.files ?? [])])
    input.oncancel = () => resolve([])
    input.click()
  }).finally(() => input.remove())
}

/** What the app reads of a file. The name of a dropped one can be a path. */
export type DeviceFile = Pick<File, "name" | "arrayBuffer">

/**
 * The files that someone dropped, also those in folders. The browser tells what
 * they are only during the event, and reads folders later, one after the other.
 */
export function droppedFiles({
  items,
}: DataTransfer): AsyncIterable<DeviceFile> {
  const dropped = [...items].flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry() : null
    return (entry?.isDirectory ? entry : item.getAsFile()) ?? []
  })
  return (async function* () {
    for (const item of dropped) {
      if (item instanceof File) yield item
      else yield* filesOf(item, item.name)
    }
  })()
}

/** What cannot be read rejects in `arrayBuffer`, also a whole folder. */
async function* filesOf(
  entry: FileSystemEntry,
  name: string
): AsyncGenerator<DeviceFile> {
  if (!entry.isDirectory) {
    const read = () =>
      new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject)
      )
    yield { name, arrayBuffer: async () => (await read()).arrayBuffer() }
    return
  }
  // Of no use here, as in `readFiles`.
  if (/^\.git$/i.test(entry.name)) return
  const reader = (entry as FileSystemDirectoryEntry).createReader()
  for (;;) {
    // It comes in parts, and the last one is empty.
    const part = new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject)
    )
    const entries = await part.catch(() => null)
    if (!entries) yield { name, arrayBuffer: () => part as Promise<never> }
    if (!entries?.length) return
    for (const child of entries) yield* filesOf(child, `${name}/${child.name}`)
  }
}

export function saveFile(
  name: string,
  content: Uint8Array<ArrayBuffer>,
  type: string
): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  // There is no telling when the browser has read it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** A project's name as the name of a file. */
export const fileNameOf = (name: string) =>
  // The control characters are what some systems refuse.
  // eslint-disable-next-line no-control-regex
  name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/^\.+|[. ]+$/g, "") ||
  "project"
