/**
 * Browsers open a file that is dropped on a page, and leave the app for it. This
 * refuses the files that nothing on the page takes.
 */
export function refuseOtherDrops(): void {
  for (const type of ["dragover", "drop"] as const) {
    addEventListener(type, (event) => {
      const { dataTransfer, defaultPrevented } = event
      if (defaultPrevented || !dataTransfer?.types.includes("Files")) return
      event.preventDefault()
      dataTransfer.dropEffect = "none"
    })
  }
}
