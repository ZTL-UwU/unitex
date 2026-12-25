import { createFakeDriver } from "@unitex/compiler-api/fake"
import { createProject } from "@unitex/project-model"
import type { ProjectId } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { userEvent } from "vitest/browser"
import * as Y from "yjs"

import { openIndexedDbStorage } from "../src/indexeddb.ts"
import { openWorkbench, type Workbench } from "../src/workbench.ts"

/*
 * The real Tinymist and the real editor, while other people write in the same
 * text through Yjs.
 */

let workbench: Workbench
const box = document.createElement("div")
box.style.cssText = "height: 400px; width: 800px"

beforeEach(async () => {
  const storage = openIndexedDbStorage(`language-${crypto.randomUUID()}`)
  const created = createProject({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [{ path: "main.typ", text: "= One <one>\n\nHere: \n\nEnd" }],
  })
  if (!created.ok) throw new Error("Not created")
  const id = crypto.randomUUID() as ProjectId
  await storage.documents.append(id, Y.encodeStateAsUpdate(created.project.doc))
  await storage.projects.put({ id, name: "X", createdAt: 1, updatedAt: 1 })
  const driver = createFakeDriver({ language: "typst" })
  const engines = [{ name: "Fake", driver, place: "browser" as const }]
  const opened = await openWorkbench(storage, id, engines)
  if (!opened.ok) throw new Error(opened.problem.type)
  workbench = opened.workbench
  await workbench.files.load()
  box.append(workbench.files.getState().editor!.element)
  document.body.append(box)
  workbench.files.jumpTo({ path: "main.typ" as never, line: 3, column: 7 })
})
afterEach(async () => {
  await workbench.close()
  box.replaceChildren()
})

/** What everyone has. */
const shared = () => {
  const file = workbench.document.project.fileAt("main.typ")
  if (file?.kind !== "text") throw new Error("No main file")
  return file.text
}
const rows = () =>
  Array.from(
    box.querySelectorAll(".suggest-widget.visible .monaco-list-row"),
    ({ textContent }) => textContent!
  )
const visible = () =>
  Array.from(
    box.querySelectorAll<HTMLElement>(".view-line"),
    (line) => [Number.parseFloat(line.style.top), line.textContent!] as const
  )
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text.replaceAll("\u00A0", " "))
    .join("\n")

/** The editor and the project agree. */
const bothAre = (text: string) =>
  vi.waitFor(() => {
    expect(shared().toString()).toBe(text)
    expect(visible()).toBe(text)
  })

async function openList() {
  await userEvent.keyboard("#hea")
  await vi.waitFor(() => expect(rows()[0]).toContain("heading"), 20_000)
}

test("nothing opens in a text that nobody can change", async () => {
  const askForList = "{Escape}{Control>} {/Control}"
  await openList()
  await userEvent.keyboard("{Escape}")
  await vi.waitFor(() => expect(rows()).toEqual([]))
  await userEvent.keyboard(askForList)
  await vi.waitFor(() => expect(rows()[0]).toContain("heading"))
  workbench.files.getState().editor!.updateSettings({ readOnly: true })
  await userEvent.keyboard(askForList)
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(rows()).toEqual([])
})

test("an accepted completion is one step to undo", async () => {
  await openList()
  await userEvent.keyboard("{Tab}")
  await bothAre("= One <one>\n\nHere: #heading()\n\nEnd")
  await userEvent.keyboard("{Escape}{Escape}{Control>}z{/Control}")
  await bothAre("= One <one>\n\nHere: #hea\n\nEnd")
})

test("someone else's line above moves the insertion", async () => {
  await openList()
  shared().insert(0, "Theirs\n")
  await userEvent.keyboard("{Tab}")
  await vi.waitFor(() => expect(visible()).toContain("Theirs"))
  const text = shared().toString()
  // The list may have closed, and then Tab writes a tab or spaces.
  expect(text).toMatch(
    /^Theirs\n= One <one>\n\nHere: #hea(?:ding\(\)|\s+)\n\nEnd$/
  )
  await bothAre(text)
})

test("someone else's word in the same line does, too", async () => {
  await openList()
  const { length } = "= One <one>\n\n"
  shared().insert(length, "😀 Now ")
  await userEvent.keyboard("{Tab}")
  await vi.waitFor(() => expect(visible()).toContain("Now"))
  const text = shared().toString()
  expect(text).toMatch(
    /^= One <one>\n\n😀 Now Here: #hea(?:ding\(\)|\s+)\n\nEnd$/
  )
  await bothAre(text)
})

test("someone else deletes the line where the list is", async () => {
  await openList()
  shared().delete("= One <one>\n".length, "\nHere: #hea".length)
  await userEvent.keyboard("{Tab}")
  await vi.waitFor(() => expect(visible()).not.toContain("Here"))
  const text = shared().toString()
  expect(text).toMatch(/^= One <one>\n(?:heading\(\)|#heading\(\)|\s*)\n\nEnd$/)
  await bothAre(text)
})
