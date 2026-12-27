import { FileTree, type FileActions } from "@unitex/app-ui"
import { createElement, useState } from "react"
import { createRoot } from "react-dom/client"
import { expect, onTestFinished, test, vi } from "vitest"

const paths = ["closed/x.tex", "open/one.tex", "main.tex"]
const actions = {
  onMove: () => true,
  onDropFiles: () => {},
} as unknown as FileActions

/** A drag that has highlighted `open`, and opened `closed` on the way. */
async function startDrag(from: string | null) {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  onTestFinished(() => {
    root.unmount()
    container.remove()
  })
  function Tree(props: { paths: string[]; actions?: FileActions }) {
    const [expandedFolders, onExpandedFoldersChange] = useState<
      ReadonlySet<string>
    >(new Set(["open"]))
    return createElement(FileTree, {
      files: props.paths.map((path) => ({ id: path, path })),
      actions: props.actions,
      expandedFolders,
      onExpandedFoldersChange,
      onOpen: () => {},
    })
  }
  const show = (shown: string[], actions?: FileActions) =>
    root.render(createElement(Tree, { paths: shown, actions }))
  show(paths, actions)
  const row = (path: string) =>
    container.querySelector(`[data-row="${CSS.escape(path)}"]`)!
  await vi.waitFor(() => expect(row("main.tex")).not.toBeNull())

  const dataTransfer = new DataTransfer()
  if (!from) dataTransfer.items.add(new File([""], "new.tex"))
  const drag = (type: string, path: string) =>
    row(path).dispatchEvent(
      new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })
    )
  if (from) drag("dragstart", from)
  drag("dragover", "closed")
  const isOpen = () => row("closed").getAttribute("aria-expanded")
  await vi.waitFor(() => expect(isOpen()).toBe("true"))
  drag("dragover", "open/one.tex")
  const highlighted = () => container.querySelectorAll(".ring-2").length
  await vi.waitFor(() => expect(highlighted()).toBe(1))
  const isOver = () =>
    vi.waitFor(() => expect([highlighted(), isOpen()]).toEqual([0, "false"]))
  return { show, drag, isOver }
}

test("a drag ends when its row is gone", async () => {
  const { show, drag, isOver } = await startDrag("main.tex")
  show(["closed/x.tex", "open/one.tex"], actions)
  await isOver()
  expect(drag("dragover", "open")).toBe(true)
})

test("a drag ends for someone who may not edit any more", async () => {
  const { show, drag, isOver } = await startDrag("main.tex")
  show(paths)
  await isOver()
  show(paths, actions)
  await new Promise((done) => setTimeout(done))
  expect(drag("dragover", "open")).toBe(true)
})

test("nothing stays highlighted when the row under the pointer is gone", async () => {
  const { show, isOver } = await startDrag(null)
  show(["closed/x.tex", "open/two.tex", "main.tex"], actions)
  await isOver()
})
