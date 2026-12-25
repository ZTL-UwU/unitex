import { describe, expect, onTestFinished, test, vi } from "vitest"
import { cdp, userEvent } from "vitest/browser"
import {
  Awareness,
  encodeAwarenessUpdate,
  applyAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness"

import { MonacoBinding } from "../src/index.ts"
import {
  Client,
  frames,
  monaco,
  pair,
  stateOf,
  Y,
  type ClientOptions,
  person,
} from "./client.ts"

const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))

/** Two people with names, and the caret of the second one. */
async function people(text: string, options: ClientOptions = {}) {
  const both = await pair(text, options)
  both.a.awareness.setLocalStateField("user", {
    ...person,
    name: "Ada",
    color: 1,
  })
  both.b.awareness.setLocalStateField("user", {
    ...person,
    name: "Bo",
    color: 2,
  })
  return both
}

/** What a model shows of the others: offsets, with `|` for the caret. */
function drawn({ model }: { model: monaco.editor.ITextModel }): string[] {
  return model
    .getAllDecorations()
    .filter(({ options }) =>
      (options.className ?? options.beforeContentClassName)?.startsWith(
        "remote-"
      )
    )
    .map(({ range, options }) => {
      const from = model.getOffsetAt(range.getStartPosition())
      const to = model.getOffsetAt(range.getEndPosition())
      const name = options.className ?? options.beforeContentClassName!
      const color = name.slice(-1)
      return options.className ? `${color}: ${from}-${to}` : `${color}: |${to}`
    })
    .sort()
}

const labels = (client: Client) =>
  [...client.host.querySelectorAll<HTMLElement>(".remote-label")].filter(
    (label) => label.checkVisibility({ visibilityProperty: true })
  )
const names = (client: Client) => labels(client).map((l) => l.textContent)

/** A state as someone could send it who does not use our client. */
function receive(client: Client, state: unknown): Awareness {
  const other = new Awareness(new Y.Doc())
  other.setLocalState(state as Record<string, unknown>)
  const update = encodeAwarenessUpdate(other, [other.clientID])
  applyAwarenessUpdate(client.awareness, update, "network")
  client.doc.once("destroy", () => other.destroy())
  return other
}
const at = (client: Client, offset: number) =>
  Y.relativePositionToJSON(
    Y.createRelativePositionFromTypeIndex(client.text, offset, -1)
  ) as object

describe("Carets", () => {
  test("show where the others are, and move with the text", async () => {
    const { a, b } = await people("one two three")
    b.editor.focus()
    b.caret = 4
    await frames()
    expect(drawn(a)).toEqual(["2: |4"])
    expect(drawn(b)).toEqual(["1: |0"])

    b.selections = [[7, 4]]
    await frames()
    expect(drawn(a)).toEqual(["2: 4-7", "2: |4"])
    a.edit(7, 0, "Y")
    a.edit(4, 0, "X")
    a.edit(0, 0, "Z")
    await frames()
    // Still around the word, for both.
    expect(a.value).toBe("Zone XtwoY three")
    expect(b.selections).toEqual([[9, 6]])
    expect(drawn(a)).toEqual(["2: 6-9", "2: |6"])

    a.edit(5, 5, "")
    await frames()
    expect(drawn(a)).toEqual(["2: |5"])
  })

  test("stay in place while the others type there", async () => {
    const { a, b } = await people("one two")
    b.editor.focus()
    b.caret = 4
    a.edit(4, 0, "X")
    await userEvent.keyboard("bcd")
    await frames()
    expect(a.value).toBe("one bcdXtwo")
    expect(b.caret).toBe(7)
    expect(drawn(a)).toEqual(["2: |7"])
  })

  test("are converted while edits are held, in both directions", async () => {
    const { a, b } = await people("one |two")
    b.editor.focus()
    a.editor.focus()
    a.editor.trigger("test", "compositionStart", null)
    await userEvent.keyboard("n")
    b.edit(1, 0, "XYZ")
    b.caret = b.value.length
    await frames()
    expect(a.value).toBe("one ntwo")
    expect(b.value).toBe("oXYZne ntwo")
    expect(drawn(a)).toEqual(["2: |8"])
    expect(drawn(b)).toEqual(["1: |8"])
    // One in the middle of text that the editor does not have yet.
    b.caret = 3
    await frames()
    expect(drawn(a)).toEqual(["2: |1"])
  })

  test("of someone whose text has not arrived yet are drawn later", async () => {
    const { a, b, network } = await people("one two")
    network.paused = true
    b.edit(7, 0, " three")
    b.editor.focus()
    b.caret = 13
    await frames()
    // The same place, sent once more.
    b.awareness.setLocalStateField("user", { ...person, name: "Bob", color: 2 })
    await frames()
    expect(drawn(a)).toEqual([])
    network.deliver()
    await frames()
    expect(drawn(a)).toEqual(["2: |13"])
  })

  test("are drawn again after the editor showed another model", async () => {
    const { a, b } = await people("one two")
    b.editor.focus()
    b.caret = 3
    await frames()
    const other = monaco.editor.createModel("another file")
    a.editor.setModel(other)
    await frames()
    expect(drawn({ model: other })).toEqual([])
    expect(drawn(a)).toEqual([])
    a.editor.setModel(a.model)
    await frames()
    expect(drawn(a)).toEqual(["2: |3"])
    a.editor.setModel(null)
    other.dispose()
  })

  test("are drawn for 50 people, those who came first", async () => {
    const { a, b } = await people("one two")
    b.editor.focus()
    b.caret = 3
    const come = (offset: number) =>
      receive(a, {
        user: { ...person, name: "Eve", color: 1 },
        selection: { anchor: at(a, offset), head: at(a, offset) },
      })
    const crowd = Array.from({ length: 1000 }, () => come(1))
    await frames()
    expect(drawn(a)).toHaveLength(50)
    expect(labels(a).length).toBeLessThanOrEqual(50)
    // A move does not cost anyone their place.
    b.caret = 5
    await frames()
    expect(drawn(a)).toContain("2: |5")
    // Whoever leaves makes room.
    const ids = crowd.map(({ clientID }) => clientID)
    removeAwarenessStates(a.awareness, ids.slice(0, 960), "timeout")
    await frames()
    expect(drawn(a)).toHaveLength(41)
  })

  test("go away with their owner, their editor and the binding", async () => {
    const { a, b } = await people("one two")
    b.editor.focus()
    await frames()
    expect(drawn(a)).toEqual(["2: |0"])
    // The focus went elsewhere in the app. The place still tells something.
    a.editor.focus()
    await frames()
    expect(drawn(a)).toEqual(["2: |0"])
    b.detach()
    await frames()
    expect(drawn(a)).toEqual([])
    expect(b.awareness.getLocalState()).toMatchObject({ selection: null })

    const other = receive(a, {
      user: { ...person, name: "Cy", color: 3 },
      selection: { anchor: at(a, 0), head: at(a, 3) },
    })
    await frames()
    expect(drawn(a)).toEqual(["3: 0-3", "3: |3"])
    removeAwarenessStates(a.awareness, [other.clientID], "timeout")
    await frames()
    expect(drawn(a)).toEqual([])

    receive(a, other.getLocalState())
    await frames()
    expect(drawn(a)).toHaveLength(2)
    a.binding.dispose()
    await frames()
    expect(drawn(a)).toEqual([])
    expect(names(a)).toEqual([])
  })

  test("follow the focus from one file to another", async () => {
    const { a, b } = await people("one two")
    const doc = b.doc
    const text = doc.getMap("files").set("other", new Y.Text("other"))
    const model = monaco.editor.createModel("", "plaintext")
    const second = b.addEditor()
    const { awareness } = b
    const binding = new MonacoBinding({ text, model, awareness })
    b.editor.focus()
    b.caret = 3
    await frames()
    expect(drawn(a)).toEqual(["2: |3"])

    second.setModel(model)
    binding.attach(second)
    second.focus()
    await frames()
    expect(drawn(a)).toEqual([])
    const elsewhere = awareness.getLocalState()!.selection
    expect(elsewhere).not.toBeNull()
    // An edit in the file without the focus must not take the selection back.
    a.edit(0, 0, "X")
    b.caret = 1
    await frames()
    expect(awareness.getLocalState()!.selection).toBe(elsewhere)
    binding.dispose()
    expect(awareness.getLocalState()!.selection).toBeNull()
    model.dispose()
  })

  test("of the last focused editor of two are sent", async () => {
    const { a, b } = await people("one two")
    const second = b.addEditor()
    b.editor.focus()
    b.caret = 3
    second.focus()
    second.setPosition({ lineNumber: 1, column: 6 })
    await frames()
    expect(drawn(a)).toEqual(["2: |5"])
    b.caret = 1
    await frames()
    expect(drawn(a)).toEqual(["2: |5"])
    b.editor.focus()
    await frames()
    expect(drawn(a)).toEqual(["2: |1"])
  })

  test("are drawn once per frame, however many move", async () => {
    const { a } = await people("line\n".repeat(200))
    let drawings = 0
    a.model.onDidChangeDecorations(() => {
      if (new Error().stack!.includes("/src/carets.ts")) drawings++
    })
    const others = Array.from({ length: 30 }, (_, i) =>
      receive(a, {
        user: { ...person, name: `Person ${i}`, color: (i % 6) + 1 },
        selection: { anchor: at(a, i * 10), head: at(a, i * 10 + 7) },
      })
    )
    await frames()
    expect(drawings).toBe(1)
    expect(drawn(a)).toHaveLength(60)
    a.edit(0, 0, "X")
    for (const other of others) {
      other.setLocalStateField("selection", {
        anchor: at(a, 3),
        head: at(a, 3),
      })
      const update = encodeAwarenessUpdate(other, [other.clientID])
      applyAwarenessUpdate(a.awareness, update, "network")
    }
    drawings = 0
    await frames()
    expect(drawings).toBe(1)
    expect(drawn(a)).toHaveLength(30)
  })
})

describe("Name labels", () => {
  test("show for 2 seconds after a move", async () => {
    const { a, b } = await people("one two\nthree")
    b.editor.focus()
    await frames()
    expect(names(a)).toEqual(["Bo"])
    await pause(1200)
    b.caret = 3
    await pause(1200)
    expect(names(a)).toEqual(["Bo"])
    await pause(1200)
    await frames()
    expect(names(a)).toEqual([])
    // An edit by someone else is no move, and neither is a new name.
    a.edit(0, 0, "X")
    b.awareness.setLocalStateField("user", { ...person, name: "Bob", color: 2 })
    await frames()
    expect(drawn(a)).toEqual(["2: |4"])
    expect(names(a)).toEqual([])
  })

  test("follow a change of the colour", async () => {
    const { a, b } = await people("one two")
    b.editor.focus()
    await frames()
    const [label] = labels(a)
    expect(label!.className).toBe("remote-label remote-color-2")
    b.awareness.setLocalStateField("user", { ...person, name: "Bo", color: 3 })
    await frames()
    expect(labels(a)).toEqual([label])
    expect(label!.className).toBe("remote-label remote-color-3")
  })

  test("do not show for people who were there already", async () => {
    const { b } = await people("one two")
    b.editor.focus()
    const late = new Client(Y.encodeStateAsUpdate(b.doc))
    late.binding.dispose()
    const ids = [b.awareness.clientID]
    applyAwarenessUpdate(
      late.awareness,
      encodeAwarenessUpdate(b.awareness, ids),
      "network"
    )
    const { text, model, awareness } = late
    const binding = new MonacoBinding({ text, model, awareness })
    binding.attach(late.editor)
    await frames()
    expect(drawn(late)).toEqual(["2: |0"])
    expect(names(late)).toEqual([])
    binding.dispose()
  })

  test("show while the pointer is on the caret", async () => {
    const { a, b } = await people("one two\nthree\nfour")
    b.editor.focus()
    b.caret = 11
    await pause(2400)
    expect(names(a)).toEqual([])
    const point = async (offset: number, dx = 0) => {
      const place = a.editor.getScrolledVisiblePosition(
        a.model.getPositionAt(offset)
      )!
      const position = { x: place.left + dx, y: place.top + 10 }
      await userEvent.hover(a.host, { position })
      await frames()
    }
    await point(11, 2)
    expect(names(a)).toEqual(["Bo"])
    await point(13)
    expect(names(a)).toEqual([])
    // The same column on another line.
    await point(3)
    expect(names(a)).toEqual([])
    await point(11)
    expect(names(a)).toEqual(["Bo"])
    await userEvent.hover(document.body, { position: { x: 900, y: 600 } })
    await frames()
    expect(names(a)).toEqual([])
  })

  test("stay inside the editor, and never cover their own line", async () => {
    const long = "word ".repeat(11)
    const { a } = await people(`${long}\n${long}\n${long}`)
    const show = async (offset: number, name: string) => {
      const other = receive(a, {
        user: { ...person, name, color: 3 },
        selection: { anchor: at(a, offset), head: at(a, offset) },
      })
      await frames(3)
      const [label] = labels(a)
      const box = label!.getBoundingClientRect()
      const editor = a.editor.getDomNode()!.getBoundingClientRect()
      const top =
        editor.top +
        a.editor.getScrolledVisiblePosition(a.model.getPositionAt(offset))!.top
      removeAwarenessStates(a.awareness, [other.clientID], "test")
      await frames()
      return { box, editor, line: { top, bottom: top + 20 } }
    }
    const name = "Wilhelmina Featherstonehaugh-Cholmondeley"
    for (const offset of [0, long.length, long.length + 1, a.value.length]) {
      const { box, editor, line } = await show(offset, name)
      expect(box.width).toBeGreaterThan(50)
      expect(box.width).toBeLessThanOrEqual(192)
      expect(box.height).toBeLessThanOrEqual(20)
      expect(box.left).toBeGreaterThanOrEqual(editor.left)
      expect(box.right).toBeLessThanOrEqual(editor.right)
      expect(box.top).toBeGreaterThanOrEqual(editor.top)
      const isAbove = box.bottom <= line.top + 1
      const isBelow = box.top >= line.bottom - 1
      expect(isAbove || isBelow).toBe(true)
      expect(isBelow).toBe(offset <= long.length)
    }
  })

  test("let clicks through to the text", async () => {
    const { a, b } = await people("one two\nthree four\nfive")
    b.editor.focus()
    b.caret = 8
    await frames(3)
    const box = labels(a)[0]!.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + 5, box.top + 5)
    expect(hit?.closest(".view-lines")).not.toBeNull()
    const editor = a.host.getBoundingClientRect()
    await userEvent.click(a.host, {
      position: { x: box.left - editor.left + 12, y: box.top - editor.top + 5 },
    })
    expect(a.editor.getPosition()!.lineNumber).toBe(1)
    expect(a.caret).toBeGreaterThan(0)
  })

  test("have the colours of the theme, and fade in only if wanted", async () => {
    const { a, b } = await people("one two")
    a.host.style.setProperty("--cursor-2", "rgb(1, 2, 3)")
    a.host.style.setProperty("--cursor-foreground", "rgb(4, 5, 6)")
    a.host.style.setProperty("--cursor-selection-opacity", "25%")
    b.editor.focus()
    b.selections = [[0, 3]]
    await frames(3)
    const style = getComputedStyle(labels(a)[0]!)
    expect(style.backgroundColor).toBe("rgb(1, 2, 3)")
    expect(style.color).toBe("rgb(4, 5, 6)")
    const selection = a.host.querySelector(".remote-selection")!
    expect(getComputedStyle(selection).backgroundColor).toMatch(
      /^color\(srgb 0\.0039\d* 0\.0078\d* 0\.0117\d* \/ 0\.25\)$/
    )
    const caret = a.host.querySelector(".remote-caret")!
    expect(getComputedStyle(caret).borderLeftColor).toBe("rgb(1, 2, 3)")

    const motion = (value: string) =>
      cdp().send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value }],
      })
    await motion("no-preference")
    expect(style.animationName).toBe("remote-label-in")
    await motion("reduce")
    expect(style.animationName).toBe("none")
    await motion("")
  })

  test("a caret takes up no room in its line", async () => {
    const { a, b } = await people("one two three")
    const width = () =>
      a.editor.getScrolledVisiblePosition({ lineNumber: 1, column: 14 })!.left
    await frames()
    const before = width()
    b.editor.focus()
    b.caret = 5
    await frames(3)
    const caret = a.host.querySelector(".remote-caret")!.getBoundingClientRect()
    expect(caret.height).toBe(20)
    expect(width()).toBe(before)
  })
})

describe("Remote names and colours", () => {
  const selection = (client: Client) => ({
    anchor: at(client, 1),
    head: at(client, 2),
  })

  test("a name is only ever text", async () => {
    const requests = vi.spyOn(window, "fetch")
    const { a } = await people("one two")
    const name = `<img src=//evil.test onerror=alert(1)>`
    receive(a, { user: { ...person, name, color: 1 }, selection: selection(a) })
    await frames(3)
    expect(names(a)).toEqual([name])
    expect(labels(a)[0]!.childElementCount).toBe(0)
    expect(a.host.querySelector("img")).toBeNull()
    expect(requests).not.toHaveBeenCalled()
  })

  test("one that hides, reverses or fills the line is cleaned", async () => {
    const { a } = await people("one two")
    const name = `A\u202e\u2066b\n\n\u0000c${"x".repeat(200)}`
    receive(a, { user: { ...person, name, color: 1 }, selection: selection(a) })
    await frames(3)
    expect(names(a)).toEqual([`Ab c${"x".repeat(36)}`])
    const label = labels(a)[0]!
    expect(getComputedStyle(label).unicodeBidi).toBe("isolate")
    expect(label.getBoundingClientRect().height).toBeLessThanOrEqual(20)
  })

  test("a bad state draws nothing and breaks nothing", async () => {
    const { a, b } = await people("one two")
    const good = selection(a)
    const user = { ...person, name: "Eve", color: 1 }
    const { type } = good.anchor as { type: unknown }
    const named = { type, tname: "evil" }
    for (const state of [
      {
        user: {
          ...person,
          name: "Eve",
          color: "red; background: url(//evil.test)",
        },
      },
      { user: { ...person, name: "Eve", color: 7 }, selection: good },
      { user: { ...person, name: "Eve", color: "1" }, selection: good },
      {
        user: { ...person, name: { toString: "x" }, color: 1 },
        selection: good,
      },
      { user: "Eve", selection: good },
      { selection: good },
      { user, selection: "x" },
      { user, selection: { anchor: null, head: null } },
      { user, selection: { anchor: good.anchor } },
      { user, selection: { anchor: {}, head: {} } },
      // Yjs would look up the name and not the ID.
      { user, selection: { anchor: named, head: named } },
      {
        user,
        selection: { anchor: { tname: "evil" }, head: { tname: "evil" } },
      },
      {
        user,
        selection: {
          ...good,
          head: { ...good.head, item: { client: 1e300, clock: -1 } },
        },
      },
      {
        user,
        // Text that will never come.
        selection: {
          ...good,
          head: { ...good.head, item: { client: 5, clock: 1e9 } },
        },
      },
      [],
      7,
    ]) {
      receive(a, state)
    }
    await frames(3)
    expect(drawn(a)).toEqual([])
    expect(names(a)).toEqual([])
    expect([...a.doc.share.keys()]).toEqual(["files"])
    // The others are still shown.
    b.editor.focus()
    await frames()
    expect(drawn(a)).toEqual(["2: |0"])
  })

  test("a position in another text is not drawn here", async () => {
    const { a } = await people("one two")
    const other = new Y.Text("something else")
    a.doc.getMap("files").set("other", other)
    const json = (offset: number) =>
      Y.relativePositionToJSON(
        Y.createRelativePositionFromTypeIndex(other, offset, -1)
      ) as object
    const user = { ...person, name: "Eve", color: 1 }
    receive(a, { user, selection: { anchor: json(0), head: json(3) } })
    // It says that it is in this text, but its item is in the other.
    const { type } = at(a, 0) as { type: unknown }
    receive(a, {
      user,
      selection: {
        anchor: { ...json(3), type },
        head: { ...json(3), type },
      },
    })
    await frames()
    expect(drawn(a)).toEqual([])
  })
})

test("30 people in a long file", async () => {
  const client = new Client(stateOf("some words on a line\n".repeat(5000)))
  // As after months of work: many pieces, which Yjs has to walk through.
  client.doc.transact(() => {
    for (let i = 0; i < 5000; i++) client.text.insert(i * 21, "x")
  }, "test")
  for (let i = 0; i < 30; i++) {
    receive(client, {
      user: { ...person, name: `Person ${i}`, color: (i % 6) + 1 },
      selection: {
        anchor: at(client, i * 3000),
        head: at(client, i * 3000 + 9),
      },
    })
  }
  await frames(3)
  expect(drawn(client)).toHaveLength(60)
  client.caret = 50_000

  let drawing = 0
  const request = window.requestAnimationFrame.bind(window)
  onTestFinished(() => void vi.restoreAllMocks())
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((run) => {
    if (!new Error().stack!.includes("/src/carets.ts")) return request(run)
    return request((time) => {
      const start = performance.now()
      run(time)
      drawing = performance.now() - start
    })
  })
  const start = performance.now()
  for (let i = 0; i < 50; i++) {
    client.editor.trigger("test", "type", { text: "a" })
  }
  const typing = (performance.now() - start) / 50
  await frames()
  expect(drawing).toBeGreaterThan(0)
  expect(typing + drawing).toBeLessThan(16)
})
