import type { SourceLocation } from "@unitex/compiler-api"
import {
  offsetOf,
  parseAwarenessState,
  type AwarenessState,
} from "@unitex/monaco-yjs"
import type { FileId, Project } from "@unitex/project-model"

import { createStore, type Store } from "../store.ts"
import type { ServerSync } from "./server-document.ts"

/** Someone else who has the project open, in however many windows. */
export type PersonHere = AwarenessState["user"] & {
  /** In the window that they used last. */
  file: FileId | null
}

export interface People extends Store<{ people: readonly PersonHere[] }> {
  /** Where someone's caret is now. */
  caretOf(id: string): SourceLocation | null
  /** Tells the others which file this window shows. */
  showFile(id: FileId | null): void
  stop(): void
}

/**
 * How long a lost connection, here or at the other end, goes unmentioned. The
 * first new attempt starts within 5 seconds, so most losses are over by then.
 */
export const SHORT_LOSS_MS = 6000

interface Window {
  state: AwarenessState
  /** Counts up, so the highest is the one that was used last. */
  usedAt: number
}

/** Who has the project open. The order is that in which they came. */
export function watchPeople(
  awareness: ServerSync["awareness"],
  project: Project
): People {
  const windows = new Map<number, Window>()
  const here = new Map<string, PersonHere>()
  const leaving = new Map<string, ReturnType<typeof setTimeout>>()
  const store = createStore<{ people: readonly PersonHere[] }>({ people: [] })
  let uses = 0
  let file: FileId | null = null

  function read(client: number) {
    if (client === awareness.clientID) return
    const state = parseAwarenessState(awareness.getStates().get(client))
    if (state) windows.set(client, { state, usedAt: ++uses })
    else windows.delete(client)
  }

  function lastWindowOf(id: string): AwarenessState | undefined {
    let last: Window | undefined
    for (const window of windows.values()) {
      if (window.state.user.id !== id) continue
      if (!last || window.usedAt > last.usedAt) last = window
    }
    return last?.state
  }

  function update() {
    for (const { state } of windows.values()) {
      const { id } = state.user
      clearTimeout(leaving.get(id))
      leaving.delete(id)
      if (!here.has(id)) here.set(id, { ...state.user, file: null })
    }
    for (const id of here.keys()) {
      const last = lastWindowOf(id)
      if (last) here.set(id, { ...last.user, file: last.file as FileId | null })
      else if (!leaving.has(id)) {
        // Whoever loads the page again is back in a moment.
        const leave = () => {
          leaving.delete(id)
          here.delete(id)
          show()
        }
        leaving.set(id, setTimeout(leave, SHORT_LOSS_MS))
      }
    }
    show()
  }

  /** Carets move all the time, and that alone changes nothing here. */
  function show() {
    const people = [...here.values()]
    const before = store.getState().people
    if (JSON.stringify(people) !== JSON.stringify(before)) store.set({ people })
  }

  const onChange = (
    changes: Record<"added" | "updated" | "removed", number[]>
  ) => {
    for (const client of Object.values(changes).flat()) read(client)
    update()
  }
  for (const client of awareness.getStates().keys()) read(client)
  update()
  awareness.on("change", onChange)

  const share = () => awareness.setLocalStateField("file", file)
  // The provider says goodbye when the page is hidden, also if it comes back.
  const onPageShow = () => {
    if (awareness.getLocalState()) return
    awareness.setLocalState({})
    share()
  }
  addEventListener("pageshow", onPageShow)

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    caretOf(id) {
      const { file: fileId, selection } = lastWindowOf(id) ?? {}
      const file = fileId && project.file(fileId as FileId)
      if (!file || file.kind !== "text" || !selection) return null
      const offset = offsetOf(file.text, selection.head)
      if (offset === undefined) return null
      const before = file.text.toString().slice(0, offset)
      return {
        path: file.path,
        line: before.split("\n").length,
        column: offset - before.lastIndexOf("\n"),
      }
    },
    showFile(id) {
      if (id === file) return
      file = id
      share()
    },
    stop() {
      awareness.off("change", onChange)
      removeEventListener("pageshow", onPageShow)
      for (const timer of leaving.values()) clearTimeout(timer)
    },
  }
}
