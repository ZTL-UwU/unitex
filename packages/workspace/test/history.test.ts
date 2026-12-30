import {
  createProject,
  encodeParts,
  type HistoryPart,
  type NamedVersion,
  type ProjectId,
} from "@unitex/project-model"
import type { Client } from "@unitex/server-api"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  historyEdits,
  historyReader,
  readParts,
  watchRestore,
} from "../src/window/history.ts"
import type { Workbench } from "../src/workbench.ts"

function paper() {
  const result = createProject({
    target: { language: "typst", version: "0.14.2" },
    main: "main.typ",
    files: [{ path: "main.typ", text: "First" }],
  })
  if (!result.ok) throw new Error("Not created")
  const { project } = result
  const file = project.view.main!
  if (file.kind !== "text") throw new Error("Not text")
  const part = (seq: number): HistoryPart => ({
    first: 1,
    seq,
    start: 1,
    end: seq,
    user: null,
    update: Y.encodeStateAsUpdate(project.doc).slice(),
  })
  return { project, file, part }
}

test("a cut off answer is retried, at most twice", async () => {
  const bytes = encodeParts([paper().part(1)])
  const read = vi.fn(async () => bytes.slice(0, -1))
  await expect(readParts(read)).rejects.toThrow()
  expect(read).toHaveBeenCalledTimes(3)
  read.mockResolvedValueOnce(bytes.slice(0, 2)).mockResolvedValueOnce(bytes)
  expect(await readParts(read)).toHaveLength(1)
})

test("a growing window replaces its previous parts", async () => {
  const { file, part } = paper()
  let latest = 1
  const getHistoryParts = vi.fn(async () => encodeParts([part(latest)]))
  const client = {
    getHistoryParts,
    getHistory: async () => ({
      latest,
      versions: [],
      people: [],
      completeSince: { seq: 0, at: null },
    }),
  } as unknown as Client
  const project = crypto.randomUUID() as ProjectId
  const read = historyReader({ id: project } as Workbench, client, false)
  const first = await read(() => false)
  file.text.insert(5, " draft")
  latest++
  const second = await read(() => false)
  expect(getHistoryParts).toHaveBeenLastCalledWith({
    params: { project, after: 1 },
  })
  expect(second?.model).toBe(first?.model)
  expect(second?.data.sittings).toMatchObject([{ from: 0, to: 2 }])
  expect(second?.model.projectAt(2).textOf(file.id)).toBe("First draft")
})

test("an undo leaves later writing at the same place alone", () => {
  const { project, file } = paper()
  const actions = historyEdits(project, () => true)
  const { undo } = actions.edit(() => {
    file.text.delete(0, 5)
    file.text.insert(0, "Second")
    return { ok: true }
  })
  file.text.insert(0, "Other ")
  undo()
  expect(file.text.toString()).toContain("Other ")
  expect(file.text.toString()).toContain("First")
  expect(file.text.toString()).not.toContain("Second")
  actions.close()
})

test("writing while Before restoring is being saved needs another confirmation", async () => {
  const { project, file } = paper()
  const show = vi.fn()
  const dialog = watchRestore(project, show)
  const apply = vi.fn()
  const request = { moment: 1, files: new Set([file.id]), seen: [] }
  const answer = await dialog.restore(
    request,
    async () => {
      file.text.insert(0, "New sentence. ")
      return { seq: 2 } as NamedVersion
    },
    apply
  )
  expect(answer).toEqual({ ok: false, reason: "written-meanwhile" })
  expect(show).toHaveBeenLastCalledWith([
    expect.objectContaining({ text: "New sentence. " }),
  ])
  expect(apply).not.toHaveBeenCalled()
  dialog.stop()
})

test("a failed Before restoring changes nothing", async () => {
  const { project, file } = paper()
  const dialog = watchRestore(project, () => {})
  const apply = vi.fn()
  const answer = await dialog.restore(
    { moment: 1, files: new Set([file.id]), seen: [] },
    () => Promise.reject(new Error("Full")),
    apply
  )
  expect(answer).toEqual({ ok: false, reason: "failed" })
  expect(apply).not.toHaveBeenCalled()
  dialog.stop()
})

test("closing the dialog while naming still protects new writing", async () => {
  const { project, file } = paper()
  const dialog = watchRestore(project, () => {})
  const apply = vi.fn()
  let finish!: (version: NamedVersion) => void
  const saving = new Promise<NamedVersion>((resolve) => {
    finish = resolve
  })
  const result = dialog.restore(
    { moment: 1, files: new Set([file.id]), seen: [] },
    () => saving,
    apply
  )
  dialog.stop()
  file.text.insert(0, "Still writing. ")
  finish({ seq: 2 } as NamedVersion)
  expect(await result).toEqual({ ok: false, reason: "written-meanwhile" })
  expect(apply).not.toHaveBeenCalled()
})
