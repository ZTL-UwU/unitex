import { createFakeDriver } from "@unitex/compiler-api/fake"
import { createProject } from "@unitex/project-model"
import type { ProjectId } from "@unitex/project-model"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import { openIndexedDbStorage } from "../src/indexeddb.ts"
import { openWorkbench } from "../src/workbench.ts"

test("lets the engine prepare for the place where the caret rests", async () => {
  const storage = openIndexedDbStorage(`workbench-${crypto.randomUUID()}`)
  const created = createProject({
    target: { language: "typst", version: "0.14.2" },
    main: "main.typ",
    files: [{ path: "main.typ", text: "One\nTwo\nThree" }],
  })
  if (!created.ok) throw new Error("Not created")
  const id = crypto.randomUUID() as ProjectId
  await storage.documents.append(id, Y.encodeStateAsUpdate(created.project.doc))
  await storage.projects.put({ id, name: "X", createdAt: 1, updatedAt: 1 })

  const driver = createFakeDriver({ language: "typst" })
  const engines = [{ name: "Fake", driver, place: "browser" as const }]
  const opened = await openWorkbench(storage, id, engines)
  if (!opened.ok) throw new Error(opened.problem.type)
  const { files, compile, close } = opened.workbench
  await files.load()
  const { editor } = files.getState()
  const box = document.createElement("div")
  box.style.height = "400px"
  box.append(editor!.element)
  document.body.append(box)
  await vi.waitFor(() => expect(compile.getState().live?.result?.ok).toBe(true))

  const places = () =>
    driver.calls.flatMap((call) =>
      call.call === "prepare" ? [call.location.line] : []
    )
  const go = (line: number) =>
    files.jumpTo({ path: "main.typ" as never, line, column: 1 })
  // Only where it stays.
  go(2)
  go(3)
  await vi.waitFor(() => expect(places()).toEqual([3]), { timeout: 3000 })
  await close()
})
