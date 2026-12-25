import type {} from "@vitest/browser-playwright"
import * as monaco from "monaco-editor"
import EditorWorker from "monaco-editor/editor/editor.worker?worker"
import { afterEach, expect } from "vitest"
import { cdp } from "vitest/browser"
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
} from "y-protocols/awareness"
import * as Y from "yjs"

import { MonacoBinding, type AwarenessState } from "../src/index.ts"
import "../src/styles.css"

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

export { monaco, Y }

/** What the server says about someone, besides the name. */
export const person = { id: "1", color: 1, isReader: false } as const

export interface ClientOptions {
  /** Monaco's input mode: EditContext, or a hidden textarea. */
  editContext?: boolean
  /** Of the hosting element, in pixels. */
  height?: number
  user?: AwarenessState["user"]
  /** Yjs picks one by chance, and it decides whose text goes first. */
  clientID?: number
}

export const editorOptions: monaco.editor.IStandaloneEditorConstructionOptions =
  {
    minimap: { enabled: false },
    fontSize: 14,
    lineHeight: 20,
    // Would take the Enter key for itself, now and then.
    quickSuggestions: false,
    // Would ask about U+2028.
    unusualLineTerminators: "off",
  }

/** One person: a document, a model and an editor, bound to each other. */
export class Client {
  readonly doc = new Y.Doc()
  readonly text: Y.Text
  readonly awareness: Awareness
  readonly undoManager: Y.UndoManager
  readonly host = document.createElement("div")
  readonly model: monaco.editor.ITextModel
  readonly editor: monaco.editor.IStandaloneCodeEditor
  readonly binding: MonacoBinding
  readonly detach: () => void
  readonly mismatches: { expected: number; shared: number }[] = []
  deletions = 0
  private readonly otherEditors: monaco.editor.IStandaloneCodeEditor[] = []

  constructor(state: Uint8Array, options: ClientOptions = {}) {
    if (options.clientID) this.doc.clientID = options.clientID
    Y.applyUpdate(this.doc, state)
    this.text = this.doc.getMap("files").get("main") as Y.Text
    this.awareness = new Awareness(this.doc)
    if (options.user) this.awareness.setLocalStateField("user", options.user)
    this.undoManager = new Y.UndoManager(this.text)
    this.host.style.cssText = `width: 480px; height: ${options.height ?? 240}px`
    document.body.append(this.host)
    this.model = monaco.editor.createModel("", "plaintext")
    this.editor = monaco.editor.create(this.host, {
      ...editorOptions,
      model: this.model,
      editContext: options.editContext ?? true,
    })
    this.binding = new MonacoBinding({
      text: this.text,
      model: this.model,
      awareness: this.awareness,
      undoManager: this.undoManager,
      onMismatch: (lengths) => this.mismatches.push(lengths),
      onTextDeleted: () => this.deletions++,
    })
    this.detach = this.binding.attach(this.editor)
    clients.add(this)
  }

  get value(): string {
    return this.model.getValue()
  }

  get shared(): string {
    return this.text.toString()
  }

  /** The caret as an offset. */
  get caret(): number {
    return this.model.getOffsetAt(this.editor.getPosition()!)
  }

  set caret(offset: number) {
    this.editor.setPosition(this.model.getPositionAt(offset))
  }

  /** Selections as pairs of offsets, each with the moving end last. */
  get selections(): [number, number][] {
    return this.editor.getSelections()!.map((selection) => [
      this.model.getOffsetAt({
        lineNumber: selection.selectionStartLineNumber,
        column: selection.selectionStartColumn,
      }),
      this.model.getOffsetAt(selection.getPosition()),
    ])
  }

  set selections(offsets: [number, number][]) {
    this.editor.setSelections(
      offsets.map(([anchor, head]) =>
        monaco.Selection.fromPositions(
          this.model.getPositionAt(anchor),
          this.model.getPositionAt(head)
        )
      )
    )
  }

  /** An edit by this person, as the editor makes one. */
  edit(offset: number, length: number, text: string): void {
    const range = monaco.Range.fromPositions(
      this.model.getPositionAt(offset),
      this.model.getPositionAt(offset + length)
    )
    this.editor.pushUndoStop()
    this.editor.executeEdits("test", [{ range, text, forceMoveMarkers: true }])
    this.editor.pushUndoStop()
  }

  /** Another editor with the same model, attached to the binding. */
  addEditor(): monaco.editor.IStandaloneCodeEditor {
    const host = document.body.appendChild(document.createElement("div"))
    host.style.cssText = this.host.style.cssText
    const editor = monaco.editor.create(host, {
      ...editorOptions,
      model: this.model,
    })
    editor.onDidDispose(() => host.remove())
    this.otherEditors.push(editor)
    this.binding.attach(editor)
    return editor
  }

  destroy(): void {
    this.binding.dispose()
    this.editor.dispose()
    for (const editor of this.otherEditors) editor.dispose()
    this.model.dispose()
    this.awareness.destroy()
    this.undoManager.destroy()
    this.doc.destroy()
    this.host.remove()
  }
}

const clients = new Set<Client>()

afterEach(() => {
  for (const client of clients) client.destroy()
  clients.clear()
})

/** A document whose file `main` has this text. */
export function stateOf(text: string): Uint8Array {
  const doc = new Y.Doc()
  doc.getMap("files").set("main", new Y.Text(text))
  return Y.encodeStateAsUpdate(doc)
}

/** Passes changes on between documents, at once or when told to. */
export class Network {
  private readonly queues = new Map<Y.Doc, Map<Y.Doc, Uint8Array[]>>()
  /** Keeps updates back until `deliver`. */
  paused = false

  constructor(...docs: Y.Doc[]) {
    for (const doc of docs) {
      const others = docs.filter((other) => other !== doc)
      this.queues.set(doc, new Map(others.map((other) => [other, []])))
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === this) return
        for (const queue of this.queues.get(doc)!.values()) queue.push(update)
        if (!this.paused) this.deliver()
      })
    }
  }

  /** Delivers everything, also what the updates themselves cause. */
  deliver(): void {
    let more = true
    while (more) {
      more = false
      for (const queues of this.queues.values()) {
        for (const [to, queue] of queues) {
          for (const update of queue.splice(0)) {
            more = true
            // Applied updates are not sent on: everyone gets them directly.
            Y.applyUpdate(to, update, this)
          }
        }
      }
    }
  }

  /** Delivers the oldest update from one document to another, if any. */
  deliverOne(from: Y.Doc, to: Y.Doc): void {
    const update = this.queues.get(from)!.get(to)!.shift()
    if (update) Y.applyUpdate(to, update, this)
  }
}

/** Passes on selections and names. */
export function connectAwareness(...clients: { awareness: Awareness }[]): void {
  const all = clients.map(({ awareness }) => awareness)
  for (const awareness of all) {
    const send = (ids: number[]) => {
      const update = encodeAwarenessUpdate(awareness, ids)
      for (const other of all) {
        if (other !== awareness) applyAwarenessUpdate(other, update, "network")
      }
    }
    if (awareness.getLocalState()) send([awareness.clientID])
    awareness.on(
      "update",
      (
        changes: Record<"added" | "updated" | "removed", number[]>,
        origin: unknown
      ) => {
        if (origin !== "network") send(Object.values(changes).flat())
      }
    )
  }
}

/** Two connected people with the same text. `|` marks the caret of the first. */
export async function pair(
  marked: string,
  options: ClientOptions = {}
): Promise<{ a: Client; b: Client; network: Network }> {
  const caret = marked.indexOf("|")
  const state = stateOf(marked.replace("|", ""))
  const a = new Client(state, options)
  const b = new Client(state, options)
  const network = new Network(a.doc, b.doc)
  connectAwareness(a, b)
  a.editor.focus()
  if (caret >= 0) a.caret = caret
  await frames()
  return { a, b, network }
}

/** Both have this text, in the editor and in the document. */
export function expectText(text: string, ...clients: Client[]): void {
  for (const client of clients) {
    expect.soft(client.value).toBe(text)
    expect.soft(client.shared).toBe(text)
    expect.soft(client.mismatches).toEqual([])
  }
  expect(clients[0]!.value).toBe(text)
}

/**
 * Waits until Monaco has drawn twice. It passes changes of the text to the
 * browser's input when it draws, so without this a test can miss damage.
 */
export async function frames(count = 2): Promise<void> {
  for (let i = 0; i < count; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
}

/** Input through Chromium's own path, for the editor with the focus. */
export const input = {
  /** The unfinished text of an input method. */
  async compose(text: string, start = text.length, end = start) {
    await cdp().send("Input.imeSetComposition", {
      text,
      selectionStart: start,
      selectionEnd: end,
    })
    await frames()
  },
  /** Ends a composition with this text, or just types it. */
  async insert(text: string) {
    await cdp().send("Input.insertText", { text })
    await frames()
  },
  async cancel() {
    await input.compose("")
  },
  async press(key: string, code: number, modifiers = 0) {
    const event = { key, windowsVirtualKeyCode: code, modifiers }
    await cdp().send("Input.dispatchKeyEvent", { type: "keyDown", ...event })
    await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", ...event })
    await frames()
  },
}
