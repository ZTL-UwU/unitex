import { createProject, type FileId } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
} from "y-protocols/awareness"
import * as Y from "yjs"

import { SHORT_LOSS_MS, watchPeople } from "../src/server/people.ts"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function open() {
  const made = createProject({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [
      { path: "main.typ", text: "one\ntwo" },
      { path: "other.typ", text: "" },
    ],
  })
  if (!made.ok) throw new Error(made.problem.type)
  const { project } = made
  const ours = new Awareness(project.doc)
  const people = watchPeople(ours, project)
  const idOf = (path: string) => project.fileAt(path)!.id

  /** Another window, whose state arrives as from the server. */
  function window(user: { id: string; name: string }) {
    const awareness = new Awareness(new Y.Doc())
    const send = () =>
      applyAwarenessUpdate(
        ours,
        encodeAwarenessUpdate(awareness, [awareness.clientID]),
        "server"
      )
    return {
      show(file: FileId | string | null, offset?: number) {
        const main = project.fileAt("main.typ")
        const at =
          offset !== undefined &&
          main?.kind === "text" &&
          (Y.relativePositionToJSON(
            Y.createRelativePositionFromTypeIndex(main.text, offset, -1)
          ) as object)
        awareness.setLocalState({
          user: { ...user, color: 1, isReader: false },
          file,
          selection: at ? { anchor: at, head: at } : null,
        })
        send()
      },
      leave() {
        awareness.setLocalState(null)
        send()
      },
    }
  }
  const shown = () =>
    people.getState().people.map(({ name, file }) => [name, file])
  return { people, project, idOf, window, shown }
}

const ben = { id: "ben", name: "Ben" }

test("someone with two windows is there once, where they were last", () => {
  const { people, idOf, window, shown } = open()
  const [first, second] = [window(ben), window(ben)]
  first.show(idOf("main.typ"), 5)
  second.show(idOf("other.typ"))
  expect(shown()).toEqual([["Ben", idOf("other.typ")]])
  expect(people.caretOf("ben")).toBeNull()

  first.show(idOf("main.typ"), 6)
  expect(shown()).toEqual([["Ben", idOf("main.typ")]])
  expect(people.caretOf("ben")).toEqual({
    path: "main.typ",
    line: 2,
    column: 3,
  })
  second.leave()
  expect(shown()).toEqual([["Ben", idOf("main.typ")]])
  people.stop()
})

test("whoever is back soon was never away", () => {
  const { people, window, shown } = open()
  const listener = vi.fn()
  const page = window(ben)
  page.show(null)
  window({ id: "eve", name: "Eve" }).show("no such file", 0)
  people.subscribe(listener)
  page.leave()
  vi.advanceTimersByTime(SHORT_LOSS_MS - 1)
  // The page was loaded again.
  const again = window(ben)
  again.show(null)
  vi.advanceTimersByTime(SHORT_LOSS_MS)
  expect(listener).not.toHaveBeenCalled()

  again.leave()
  vi.advanceTimersByTime(SHORT_LOSS_MS)
  expect(shown()).toEqual([["Eve", "no such file"]])
  expect(people.caretOf("eve")).toBeNull()
  people.stop()
})
