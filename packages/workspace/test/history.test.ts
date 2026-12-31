import {
  createProject,
  type HistoryPart,
  type ContentHash,
  type NamedVersion,
  type ProjectId,
} from "@unitex/project-model"
import {
  encodeHistoryParts,
  type Client,
  type ProjectHistory as Summary,
} from "@unitex/server-api"
import { expect, test, vi } from "vitest"
import * as Y from "yjs"

import {
  historyEdits,
  historyReader,
  openInBatches,
  readParts,
  startHistoryPolling,
  watchRestore,
} from "../src/window/history.ts"
import type { Workbench } from "../src/workbench.ts"

const summaryOf = (overrides: Partial<Summary> = {}): Summary => ({
  latest: 1,
  versions: [],
  people: [],
  lastVisit: null,
  changedBy: [],
  completeSince: { seq: 0, at: null },
  ...overrides,
})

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
  const bytes = encodeHistoryParts(summaryOf(), [paper().part(1)])
  const read = vi.fn(async () => bytes.slice(0, -1))
  const getHistory = vi.fn()
  const client = {
    getHistoryParts: read,
    getHistory,
  } as unknown as Client
  const load = () =>
    readParts(
      client,
      crypto.randomUUID() as ProjectId,
      false,
      undefined,
      () => false
    )
  await expect(load()).rejects.toThrow()
  expect(read).toHaveBeenCalledTimes(3)
  expect(getHistory).not.toHaveBeenCalled()
  read.mockResolvedValueOnce(bytes.slice(0, 2)).mockResolvedValueOnce(bytes)
  expect((await load())?.parts).toHaveLength(1)
})

test("opening makes one request for editors and viewers", async () => {
  const { part } = paper()
  const project = crypto.randomUUID() as ProjectId
  for (const readOnly of [false, true]) {
    const summary = summaryOf({
      completeSince: readOnly ? null : { seq: 0, at: null },
    })
    const getHistoryParts = vi.fn(async () =>
      encodeHistoryParts(summary, [part(1)])
    )
    const getHistory = vi.fn(async () => summary)
    const client = { getHistoryParts, getHistory } as unknown as Client
    const read = historyReader({ id: project } as Workbench, client, readOnly)
    const opened = await read(() => false)
    expect(opened?.data.latest).toBe(1)
    expect(getHistoryParts).toHaveBeenCalledTimes(1)
    expect(getHistoryParts).toHaveBeenCalledWith({
      params: { project, after: 0 },
    })
    expect(getHistory).not.toHaveBeenCalled()
    // A viewer refresh with nothing changed uses a cheap summary look and does
    // not fetch parts again.
    if (readOnly) {
      const again = await read(() => false)
      expect(again).toBeUndefined()
      expect(getHistory).toHaveBeenCalledTimes(1)
      expect(getHistoryParts).toHaveBeenCalledTimes(1)
    }
  }
})

test("openInBatches skips sittings when withSittings is false", async () => {
  const { part } = paper()
  const history = await openInBatches([part(1)], 0, () => false, false)
  expect(history?.latest).toBe(1)
})

test("a growing window replaces its previous parts", async () => {
  const { file, part } = paper()
  let latest = 1
  const getHistoryParts = vi.fn(async () =>
    encodeHistoryParts(summaryOf({ latest }), [part(latest)])
  )
  const getHistory = vi.fn()
  const client = {
    getHistoryParts,
    getHistory,
  } as unknown as Client
  const project = crypto.randomUUID() as ProjectId
  const read = historyReader({ id: project } as Workbench, client, false)
  const first = await read(() => false)
  expect(getHistory).not.toHaveBeenCalled()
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

test("polling skips ticks while the tab is hidden and checks once when visible", () => {
  vi.useFakeTimers()
  try {
    let hidden = false
    const listeners = new Set<() => void>()
    const target = {
      get hidden() {
        return hidden
      },
      addEventListener(_event: string, listener: () => void) {
        listeners.add(listener)
      },
      removeEventListener(_event: string, listener: () => void) {
        listeners.delete(listener)
      },
    }
    const onCheck = vi.fn()
    const stop = startHistoryPolling(onCheck, 10_000, target as never)

    vi.advanceTimersByTime(10_000)
    expect(onCheck).toHaveBeenCalledTimes(1)

    hidden = true
    vi.advanceTimersByTime(30_000)
    expect(onCheck).toHaveBeenCalledTimes(1)

    hidden = false
    for (const listener of listeners) listener()
    expect(onCheck).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(10_000)
    expect(onCheck).toHaveBeenCalledTimes(3)

    stop()
    for (const listener of listeners) listener()
    vi.advanceTimersByTime(20_000)
    expect(onCheck).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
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

test("writing in a file that stays as it is does not stop restoring", async () => {
  const { project, file } = paper()
  project.addFiles([{ path: "notes.typ", text: "Notes" }])
  const notes = project.fileAt("notes.typ")!
  if (notes.kind !== "text") throw new Error("Not text")
  const dialog = watchRestore(project, () => {})
  const apply = vi.fn(() => ({ ok: true, before: 2, undo() {} }) as const)
  const restore = (during: () => void) =>
    dialog.restore(
      { moment: 1, files: new Set([file.id]), seen: [] },
      async () => {
        during()
        return { seq: 2 } as NamedVersion
      },
      apply
    )
  notes.text.insert(0, "More. ")
  expect(
    await restore(() => notes.text.insert(0, "Even more. "))
  ).toMatchObject({ ok: true })
  expect(
    await restore(() => {
      notes.text.insert(0, "Again. ")
      file.text.insert(0, "New sentence. ")
    })
  ).toEqual({ ok: false, reason: "written-meanwhile" })
  expect(apply).toHaveBeenCalledTimes(1)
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

test.each([true, false])(
  "a fold during loading refreshes both answers (cut off: %s)",
  async (cutOff) => {
    const { part } = paper()
    const version = {
      id: crypto.randomUUID(),
      seq: 2,
      name: "New",
      createdAt: 1000,
      createdBy: null,
    } as NamedVersion
    let folded = 0
    const getHistoryParts = vi.fn(async () => {
      if (folded === 0) {
        folded = 1
        const bytes = encodeHistoryParts(
          summaryOf({
            latest: 2,
            completeSince: { seq: 1, at: null },
            versions: [version],
          }),
          [part(2)]
        )
        return cutOff ? bytes.slice(0, -1) : bytes
      }
      return encodeHistoryParts(
        summaryOf({
          latest: 2,
          completeSince: { seq: 1, at: null },
          versions: [version],
        }),
        [part(2)]
      )
    })
    const client = {
      getHistoryParts,
      getHistory: vi.fn(),
    } as unknown as Client
    const project = crypto.randomUUID() as ProjectId
    const result = await readParts(
      client,
      project,
      false,
      { latest: 1, folded: 0, versions: [] },
      () => false
    )
    expect(getHistoryParts).toHaveBeenCalledTimes(2)
    expect(getHistoryParts).toHaveBeenLastCalledWith({
      params: { project, after: 0 },
    })
    expect(result?.summary).toMatchObject({
      completeSince: { seq: 1 },
      versions: [{ name: "New" }],
    })
  }
)

for (const duringSave of [false, true]) {
  test.each(["rename", "move", "delete", "replace", "remove text"])(
    "%s while " + (duringSave ? "saving" : "choosing") + " needs confirmation",
    async (kind) => {
      const { project, file } = paper()
      const blob = (digit: string) => ({
        hash: digit.repeat(64) as ContentHash,
        size: 1,
      })
      project.addFiles([{ path: "plot.png", blob: blob("1") }])
      const picture = project.fileAt("plot.png")!
      const show = vi.fn()
      const dialog = watchRestore(project, show)
      const apply = vi.fn()
      const change = () => {
        switch (kind) {
          case "rename":
            return project.renameFile(file.id, "draft.typ")
          case "move":
            return project.renameFile(file.id, "paper/main.typ")
          case "delete":
            return project.deleteFile(file.id)
          case "replace":
            return project.replaceContent(picture.id, blob("2"))
          default:
            return file.text.delete(0, 3)
        }
      }
      if (!duringSave) change()
      const answer = await dialog.restore(
        { moment: 1, files: new Set([file.id, picture.id]), seen: [] },
        async () => {
          if (duringSave) change()
          return { seq: 2 } as NamedVersion
        },
        apply
      )
      expect(answer).toEqual({ ok: false, reason: "written-meanwhile" })
      expect(apply).not.toHaveBeenCalled()
      const expected =
        kind === "remove text"
          ? { kind: "removed", text: "Fir" }
          : kind === "delete"
            ? { kind: "deleted" }
            : kind === "replace"
              ? { kind: "replaced" }
              : { kind: "renamed", text: "main.typ" }
      expect(show).toHaveBeenLastCalledWith([expect.objectContaining(expected)])
      dialog.stop()
    }
  )
}
