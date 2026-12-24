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
