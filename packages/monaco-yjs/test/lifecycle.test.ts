import { describe, expect, onTestFinished, test, vi } from "vitest"
import { cdp } from "vitest/browser"

import { MonacoBinding } from "../src/index.ts"
import {
  Client,
  expectText,
  frames,
  input,
  monaco,
  pair,
  stateOf,
  Y,
  person,
} from "./client.ts"
import { Random } from "./random.ts"

const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
/** Composes through Monaco's own commands, which needs no focus. */
const compose = (client: Client, text: string, replaces = 0) => {
  if (replaces === 0) client.editor.trigger("test", "compositionStart", null)
  client.editor.trigger("test", "compositionType", {
    text,
    replacePrevCharCnt: replaces,
    replaceNextCharCnt: 0,
    positionDelta: 0,
  })
}

test("a document that is destroyed disposes of the binding", () => {
  const doc = new Y.Doc()
  const text = doc.getMap("files").set("main", new Y.Text("one"))
  const model = monaco.editor.createModel("")
  const binding = new MonacoBinding({ text, model })
  doc.destroy()
  expect(Object.hasOwn(model, "undo")).toBe(false)
  expect(() => binding.attach({} as never)).toThrow("disposed")
  model.dispose()
})

describe("Using it wrongly", () => {
  test("throws", async () => {
    const { a } = await pair("one")
    const { text, model, editor, binding } = a
    expect(() => new MonacoBinding({ text, model })).toThrow("already bound")
    expect(() => new MonacoBinding({ text: new Y.Text("x"), model })).toThrow(
      "not in a document"
    )
    expect(binding.attach(editor)).toBe(a.detach)
    binding.dispose()
    binding.dispose()
    expect(() => binding.attach(editor)).toThrow("disposed")
    new MonacoBinding({ text, model }).dispose()
  })
})

describe("Disposing", () => {
  const parts = ["binding", "editor", "model", "doc", "awareness"] as const
  const orders = parts.flatMap((first) =>
    parts.filter((part) => part !== first).map((second) => [first, second])
  )

  test.each(orders)("%s first, then %s, at any moment", async (...first) => {
    const random = new Random(1)
    for (const moment of ["idle", "typed", "held", "ended", "undone"]) {
      const { a, b } = await pair("one |two")
      b.awareness.setLocalStateField("user", {
        ...person,
        name: "Bo",
        color: 1,
      })
      b.editor.focus()
      await frames()
      if (moment !== "idle") a.edit(4, 0, "a")
      if (moment === "undone") await a.model.undo()
      if (moment === "held" || moment === "ended") {
        a.caret = 5
        compose(a, "n")
        b.edit(1, 0, "X")
        if (moment === "ended") a.editor.trigger("test", "compositionEnd", null)
        expect(a.value).toBe("one antwo")
      }
      const rest = parts.filter((part) => !first.includes(part))
      const order = [...first, ...rest.sort(() => random.next() - 0.5)]
      for (const part of order) {
        if (part === "doc" || part === "awareness") a[part].destroy()
        else a[part as "binding" | "editor" | "model"].dispose()
        // Whatever is left goes on working.
        b.edit(0, 0, "Y")
        if (!a.model.isDisposed()) a.model.setValue("abc")
        await pause()
      }
    }
  })

  test("while Monaco tells of an edit, before or after the binding", () => {
    for (const isFirst of [true, false]) {
      const client = new Client(stateOf("one"))
      const { text, model } = client
      client.binding.dispose()
      const stop = () => model.onDidChangeContent(() => binding.dispose())
      if (isFirst) stop()
      const binding: MonacoBinding = new MonacoBinding({ text, model })
      if (!isFirst) stop()
      client.edit(3, 0, "X")
      // Nothing that the user typed is lost.
      expect(text.toString()).toBe("oneX")
      client.edit(0, 0, "Y")
      expect(text.toString()).toBe("oneX")
    }
  })

  test("while Yjs tells of an edit, before or after the binding", async () => {
    for (const isFirst of [true, false]) {
      const { a, b } = await pair("one")
      const { text, model } = a
      a.binding.dispose()
      const stop = () => text.observe(() => binding.dispose())
      if (isFirst) stop()
      const binding: MonacoBinding = new MonacoBinding({ text, model })
      if (!isFirst) stop()
      b.edit(3, 0, "X")
      await pause()
      expect(text.toString()).toBe("oneX")
      if (!isFirst) expect(model.getValue()).toBe("oneX")
    }
  })

  test("leaves no timers, listeners, decorations or labels", async () => {
    onTestFinished(() => void vi.restoreAllMocks())
    /** Timers and frames that our code has asked for. */
    const pending = new Set<string>()
    for (const [start, stop] of [
      ["setTimeout", "clearTimeout"],
      ["requestAnimationFrame", "cancelAnimationFrame"],
    ] as const) {
      const request = window[start] as (run: unknown, ms?: number) => number
      const cancel = window[stop]
      vi.spyOn(window, start).mockImplementation(((
        run: (...args: unknown[]) => void,
        ms?: number
      ) => {
        // After this function and the spy around it.
        const [, , caller] = new Error()
          .stack!.split("\n")
          .filter((line) => /:\d+:\d+/.test(line))
        const isOurs = /\/src\/(binding|carets)\.ts/.test(caller!)
        const id = request((...args: unknown[]) => {
          pending.delete(start + id)
          run(...args)
        }, ms)
        if (isOurs) pending.add(start + id)
        return id
      }) as never)
      vi.spyOn(window, stop).mockImplementation((id: unknown) => {
        pending.delete(start + String(id))
        cancel(id as number)
      })
    }

    const { a, b } = await pair("one |two")
    const { text, model, awareness, undoManager } = a
    a.binding.dispose()
    const listeners = () => [
      text._eH.l.length,
      ...[a.doc, awareness, undoManager].map(({ _observers }) =>
        [..._observers].map(([name, { size }]) => `${name} ${size}`).sort()
      ),
    ]
    const before = listeners()

    const binding = new MonacoBinding({ text, model, awareness, undoManager })
    binding.attach(a.editor)
    b.awareness.setLocalStateField("user", { ...person, name: "Bo", color: 1 })
    b.editor.focus()
    await frames()
    compose(a, "n")
    b.edit(0, 0, "X")
    a.editor.trigger("test", "compositionEnd", null)
    compose(a, "n")
    b.caret = 1
    // One for the held edits after each composition, a label and a frame each.
    expect(pending.size).toBeGreaterThan(3)
    expect(a.host.querySelectorAll(".remote-label")).toHaveLength(1)
    expect(listeners()).not.toEqual(before)

    binding.dispose()
    b.binding.dispose()
    expect([...pending]).toEqual([])
    expect(listeners()).toEqual(before)
    expect(a.host.querySelectorAll(".remote-label")).toHaveLength(0)
    const classes = model
      .getAllDecorations()
      .map(({ options }) => options.className ?? options.beforeContentClassName)
    expect(classes.filter((name) => name?.startsWith("remote"))).toEqual([])
  })

  test("nothing keeps a binding in memory that was disposed of", async () => {
    const { a, b } = await pair("one two")
    b.awareness.setLocalStateField("user", { ...person, name: "Bo", color: 1 })
    a.binding.dispose()
    const { text, model, editor, awareness, undoManager } = a
    const use = () => {
      const binding = new MonacoBinding({ text, model, awareness, undoManager })
      binding.attach(editor)
      a.edit(0, 0, "X")
      b.edit(0, 0, "Y")
      binding.dispose()
      return new WeakRef(binding)
    }
    const refs = [use(), use(), use()]
    await frames(3)
    await pause(50)
    await cdp().send("HeapProfiler.collectGarbage")
    await pause(50)
    await cdp().send("HeapProfiler.collectGarbage")
    const kept = refs.filter((ref) => ref.deref() !== undefined)
    expect(kept.length).toBe(0)
    expect(a.value).toBe("YXYXYXone two")
  })
})

describe("Undo managers", () => {
  test("can be shared by two views of a file, one after the other", async () => {
    const { a, b } = await pair("one two")
    const { text, undoManager } = a
    const model = monaco.editor.createModel("", "plaintext")
    const { captureTimeout, captureTransaction } = new Y.UndoManager(text)
    a.edit(0, 0, "A")
    // The next view is there before the last one goes.
    const next = new MonacoBinding({ text, model, undoManager })
    a.binding.dispose()
    // As a provider does it that names no origin.
    b.text.insert(0, "THEIRS")
    const update = Y.encodeStateAsUpdate(b.doc)
    Y.applyUpdate(a.doc, update)
    model.pushStackElement()
    model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "x" }])
    await pause(600)
    model.applyEdits([{ range: new monaco.Range(1, 2, 1, 2), text: "y" }])
    expect(model.getValue()).toBe("xyTHEIRSAone two")
    await model.undo()
    expect(model.getValue()).toBe("THEIRSAone two")
    await model.undo()
    expect(model.getValue()).toBe("THEIRSone two")
    expect(model.canUndo()).toBe(false)
    next.dispose()
    expect(undoManager.captureTimeout).toBe(captureTimeout)
    expect(String(undoManager.captureTransaction)).toBe(
      String(captureTransaction)
    )
    model.dispose()
  })

  test("the binding's own one stops listening", () => {
    const doc = new Y.Doc()
    const text = doc.getMap("files").set("main", new Y.Text("one"))
    const model = monaco.editor.createModel("")
    const listeners = () =>
      [...doc._observers.values()].reduce((sum, { size }) => sum + size, 0)
    const before = listeners()
    const binding = new MonacoBinding({ text, model })
    expect(listeners()).toBeGreaterThan(before)
    binding.dispose()
    expect(listeners()).toBe(before)
    model.dispose()
  })
})

describe("Editors", () => {
  test("can leave and come back", async () => {
    const { a, b } = await pair("one |two")
    const other = monaco.editor.createModel("other", "plaintext")
    a.editor.setModel(other)
    a.edit(0, 0, "")
    b.edit(0, 0, "X")
    a.editor.executeEdits("test", [
      { range: new monaco.Range(1, 1, 1, 1), text: "Y" },
    ])
    expect(other.getValue()).toBe("Yother")
    a.editor.setModel(a.model)
    a.editor.focus()
    a.caret = 5
    // Monaco throws if a composition starts before it has drawn the model.
    await frames()
    await input.compose("n")
    b.edit(0, 0, "Z")
    expect(a.value).toBe("Xone ntwo")
    await input.insert("n")
    expectText("ZXone ntwo", a, b)
    expect(a.caret).toBe(7)
    other.dispose()
  })

  test("lose the focus, and no end of the composition is reported", async () => {
    const { a, b } = await pair("one |two")
    compose(a, "n")
    b.edit(0, 0, "X")
    const button = document.body.appendChild(document.createElement("button"))
    button.focus()
    button.remove()
    // Not at once, as the input method is not done yet.
    expect(a.value).toBe("one ntwo")
    await pause()
    expectText("Xone ntwo", a, b)
  })

  test("two of them compose at once", async () => {
    const { a, b } = await pair("one two")
    const second = a.addEditor()
    compose(a, "n")
    second.setPosition({ lineNumber: 1, column: 9 })
    second.trigger("test", "compositionStart", null)
    b.edit(3, 0, "X")
    a.editor.trigger("test", "compositionEnd", null)
    await pause()
    expect(a.value).toBe("none two")
    second.dispose()
    await pause()
    expectText(b.value, a, b)
    expect(a.value).toBe("nonXe two")
  })

  test("that are not attached show the edits too", async () => {
    const { a, b } = await pair("one two")
    a.detach()
    a.detach()
    b.edit(0, 0, "X")
    a.edit(1, 0, "Y")
    expectText("XYone two", a, b)
    await a.model.undo()
    expectText("Xone two", a, b)
  })
})

describe("The text is deleted from its document", () => {
  test("the model keeps it, and it can be added again", async () => {
    const { a, b } = await pair("one |two")
    a.awareness.setLocalStateField("user", { ...person, name: "Ada", color: 1 })
    b.doc.getMap("files").delete("main")
    expect([a.deletions, b.deletions]).toEqual([1, 1])
    expect(a.awareness.getLocalState()!.selection).toBeNull()
    a.edit(4, 0, "a")
    await a.model.undo()
    await input.compose("n")
    await input.insert("你")
    a.model.setValue(`${a.value}\r\n!`)
    expect(a.value).toBe("one a你two\n!")
    expect(a.model.canUndo()).toBe(false)
    expect([a.deletions, a.mismatches]).toEqual([1, []])

    a.binding.dispose()
    b.binding.dispose()
    const text = new Y.Text(a.value)
    a.doc.getMap("files").set("main", text)
    const again = new MonacoBinding({ text, model: a.model })
    const other = new MonacoBinding({
      text: b.doc.getMap("files").get("main") as Y.Text,
      model: b.model,
    })
    a.edit(0, 0, "X")
    b.edit(0, 0, "Y")
    expect([a.value, b.value]).toEqual(Array(2).fill("YXone a你two\n!"))
    again.dispose()
    other.dispose()
  })

  test("with its whole entry, and while edits are held", async () => {
    const doc = new Y.Doc()
    const entry = doc.getMap("files").set("main", new Y.Map())
    const text = entry.set("text", new Y.Text("one two"))
    const model = monaco.editor.createModel("", "plaintext")
    const { a } = await pair("")
    a.editor.setModel(model)
    const onTextDeleted = vi.fn<() => void>()
    const onMismatch = vi.fn<() => void>()
    const binding = new MonacoBinding({
      text,
      model,
      onTextDeleted,
      onMismatch,
    })
    binding.attach(a.editor)
    compose(a, "n")
    text.insert(3, "X")
    doc.getMap("files").delete("main")
    expect(onTextDeleted).toHaveBeenCalledOnce()
    compose(a, "ni", 1)
    a.editor.trigger("test", "compositionEnd", null)
    await pause()
    expect(model.getValue()).toBe("nionXe two")
    expect(onMismatch).not.toHaveBeenCalled()
    binding.dispose()
    model.dispose()
  })
})
