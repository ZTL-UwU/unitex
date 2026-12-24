/**
 * The rows of the table in the architecture's section on the Monaco binding.
 * IME input has its own file, and so have carets and names.
 */
import { describe, expect, test } from "vitest"
import { userEvent } from "vitest/browser"

import { MonacoBinding, type Editor, type Model } from "../src/index.ts"
import { ABOVE, BELOW, LF, LF_SEQUENCE, NEVER_GROWS } from "../src/monaco.ts"
import {
  Client,
  editorOptions,
  expectText,
  frames,
  monaco,
  Network,
  pair,
  stateOf,
  Y,
} from "./client.ts"

const type = (text: string) => userEvent.keyboard(text)
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms))
const command = (client: Client, id: string, args?: unknown) =>
  client.editor.trigger("test", id, args)

describe("Undo", () => {
  test("takes back only the user's own edits, with the usual keys", async () => {
    const { a, b } = await pair("one |two")
    await type("abc")
    b.edit(0, 0, "X")
    b.edit(b.value.indexOf("bc"), 0, "Y")
    b.edit(b.value.length, 0, "Z")
    expectText("Xone aYbctwoZ", a, b)
    await type("{Control>}z{/Control}")
    expectText("Xone YtwoZ", a, b)
    await type("{Control>}z{/Control}")
    expectText("Xone YtwoZ", a, b)
    await type("{Control>}{Shift>}z{/Shift}{/Control}")
    expectText("Xone aYbctwoZ", a, b)
  })

  test("leaves out updates that name no origin", async () => {
    const { a } = await pair("one")
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(a.doc))
    ;(other.getMap("files").get("main") as Y.Text).insert(0, "X")
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(other))
    expectText("Xone", a)
    expect(a.model.canUndo()).toBe(false)
    await a.model.undo()
    expectText("Xone", a)
  })

  test("does not count what the binding does itself", async () => {
    const { a, b } = await pair("one")
    b.text.insert(1, "\r")
    b.text.insertEmbed(0, { image: "x" })
    expectText("o\nne", a, b)
    expect(a.model.canUndo()).toBe(false)
    // Only what the app itself did, which names no origin.
    expect(b.undoManager.undoStack).toHaveLength(1)
  })

  test("says what there is to undo and redo", async () => {
    const { a } = await pair("one")
    const can = () => [a.model.canUndo(), a.model.canRedo()]
    expect(can()).toEqual([false, false])
    a.edit(0, 0, "X")
    expect(can()).toEqual([true, false])
    command(a, "undo")
    expect(can()).toEqual([false, true])
    command(a, "redo")
    expect(can()).toEqual([true, false])
  })

  test("puts the caret after the changed text and shows it", async () => {
    const { a, b } = await pair(`one two\n${"line\n".repeat(200)}`)
    a.edit(4, 3, "2, 3")
    a.caret = a.value.length
    a.editor.revealPosition(a.editor.getPosition()!)
    b.edit(0, 0, "X")
    command(a, "undo")
    expect(a.value.slice(0, 8)).toBe("Xone two")
    expect(a.caret).toBe(8)
    expect(a.editor.getVisibleRanges()[0]!.startLineNumber).toBe(1)
    command(a, "redo")
    expect(a.value.slice(0, 9)).toBe("Xone 2, 3")
    expect(a.caret).toBe(9)
    // Two places at once: the one that is nearest.
    a.editor.executeEdits("test", [
      { range: new monaco.Range(1, 1, 1, 1), text: "A" },
      { range: new monaco.Range(100, 1, 100, 1), text: "B" },
    ])
    a.editor.setPosition({ lineNumber: 90, column: 3 })
    command(a, "undo")
    expect(a.editor.getPosition()).toMatchObject({ lineNumber: 100, column: 1 })
  })

  test("belongs to Monaco again once the binding is gone", async () => {
    const { a } = await pair("one")
    const { captureTimeout } = new Y.UndoManager(a.text)
    a.edit(0, 0, "X")
    a.binding.dispose()
    expect(Object.keys(a.model)).not.toContain("undo")
    for (const name of ["undo", "redo", "canUndo", "canRedo"] as const) {
      expect(Object.hasOwn(a.model, name)).toBe(false)
    }
    expect(a.undoManager.captureTimeout).toBe(captureTimeout)
    a.edit(0, 0, "Y")
    expect(a.undoManager.undoStack).toHaveLength(1)
    command(a, "undo")
    expect(a.value).toBe("Xone")
  })

  test("goes on with the next binding, if it gets the same manager", async () => {
    const { a, b } = await pair("one")
    a.edit(0, 0, "X")
    a.binding.dispose()
    const { text, model, undoManager } = a
    const next = new MonacoBinding({ text, model, undoManager })
    await model.undo()
    expectText("one", a, b)
    next.dispose()
  })
})

describe("Undo steps", () => {
  /** Every text on the way back, until there is nothing more to undo. */
  async function steps(model: monaco.editor.ITextModel) {
    const texts = [model.getValue()]
    while (model.canUndo() && texts.length < 100) {
      await model.undo()
      texts.push(model.getValue())
    }
    while (model.canRedo() && texts.length < 200) {
      await model.redo()
      texts.push(model.getValue())
    }
    return texts
  }

  test.each([
    { name: "end where they do in Monaco on its own", others: false },
    { name: "are the same while others type", others: true },
  ])("$name", async ({ others }) => {
    // The others write on the first line and on the last one.
    const { a, b } = await pair("\n|\n")
    const write = () => {
      if (!others) return
      b.edit(0, 0, "#")
      b.edit(b.value.length, 0, "#")
    }
    const alone = monaco.editor.createModel("\n\n", "plaintext")
    const host = document.body.appendChild(document.createElement("div"))
    host.style.cssText = a.host.style.cssText
    const editor = monaco.editor.create(host, {
      ...editorOptions,
      model: alone,
    })
    editor.setPosition({ lineNumber: 2, column: 1 })
    const keys = (text: string) => text.match(/\{.*\}|./g)!
    for (const one of [a.editor, editor]) {
      const act = async (id: string, args: unknown = null) => {
        one.trigger("test", id, args)
        write()
        await pause()
      }
      const typeAll = async (...all: string[]) => {
        for (const key of all) {
          await type(key)
          write()
        }
      }
      one.focus()
      await typeAll(...keys("one two  three   s"))
      // Yjs would start a new step after half a second. Monaco does not.
      await pause(600)
      await typeAll("s", "{Enter}", ...keys("four five"))
      await typeAll("{Backspace}", "{Backspace}", "{Backspace}", "x")
      await typeAll("{ArrowUp}", "y", "{ArrowDown}", "{Delete}", "{Delete}")
      await typeAll("{Control>}{Backspace}{/Control}", "z", " ")
      await act("paste", { text: "a\nb" })
      await typeAll("c", "{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}", "q", "r")
      await act("editor.action.copyLinesDownAction")
      await act("editor.action.moveLinesUpAction")
      await act("undo")
      await act("undo")
      // Not where Monaco leaves the caret, but that is not the point here.
      one.setPosition({ lineNumber: 3, column: 3 })
      await typeAll(" ", " ", "s", "t")
      await act("undo")
      await act("redo")
      await typeAll("u", "v", " ")
      await act("undo")
      await typeAll(" ", "w", " ")
      await act("undo")
      await typeAll(" ", "x")
    }
    const expected = await steps(alone)
    expect(expected.length).toBeGreaterThan(24)
    const ours = await steps(a.model)
    expect(ours.map((text) => text.replaceAll("#", ""))).toEqual(expected)
    expectText(b.value, a, b)
    expect(a.value.includes("#")).toBe(others)
    editor.dispose()
    alone.dispose()
    host.remove()
  })

  test("take back a word, and leave what others wrote inside it", async () => {
    const { a, b } = await pair("|")
    await type("ab")
    b.edit(1, 0, "X")
    await type("cd")
    b.edit(4, 1, "Y")
    // Someone deletes the place where the user was.
    b.edit(2, 2, "")
    await type("e")
    expect(await steps(a.model)).toEqual(["aXYe", "XY", "aXYe"])
  })

  test("can be opened again, as linked editing does", async () => {
    const texts = []
    const { a } = await pair("")
    const alone = monaco.editor.createModel("", "plaintext")
    for (const model of [a.model, alone]) {
      const add = (text: string) =>
        model.pushEditOperations(
          [],
          [{ range: new monaco.Range(1, 1, 1, 1), text }],
          () => null
        )
      model.pushStackElement()
      add("a")
      model.pushStackElement()
      add("b")
      model.pushStackElement()
      model.popStackElement()
      add("c")
      model.pushStackElement()
      texts.push(await steps(model))
    }
    expect(texts[0]).toEqual(["cba", "a", "", "a", "cba"])
    expect(texts[0]).toEqual(texts[1])
    alone.dispose()
  })
})

describe("Local edits", () => {
  test("are sent as they are typed, with several carets too", async () => {
    const { a, b } = await pair("one\ntwo\nthree")
    a.selections = [
      [0, 0],
      [4, 6],
      [13, 13],
    ]
    await type("ab{Backspace}c")
    expectText("acone\naco\nthreeac", a, b)
  })

  test("keep their order when one event has several rounds of them", async () => {
    const { a, b } = await pair("0123456789")
    const seen: unknown[] = []
    a.model.onDidChangeContent(({ changes }) => seen.push(changes.length))
    const at = (column: number, text: string, length = 0) => ({
      range: new monaco.Range(1, column, 1, column + length),
      text,
    })
    a.model.pushEditOperations([], [at(2, "abc"), at(6, "d", 2)], () => {
      // The offsets of these are in the text that the first two have made.
      a.model.applyEdits([at(1, "X"), at(4, "", 3)])
      a.model.applyEdits([at(3, "YZ")])
      return null
    })
    expect(seen).toEqual([5])
    expect(a.value).toBe("X0YZab34d789")
    expectText(a.value, a, b)
  })

  /** Someone's own code edits the text when the caret moves. */
  const answerOnce = ({ editor, model }: Client, text: string) => {
    const listener = editor.onDidChangeCursorPosition(() => {
      listener.dispose()
      model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text }])
    })
  }

  test("in answer to a move of the caret by a remote edit", async () => {
    const { a, b } = await pair("one two|")
    answerOnce(a, "A")
    b.edit(0, 0, "XYZ")
    await pause()
    expectText("AXYZone two", a, b)
  })

  describe("more than Monaco reports one by one", () => {
    const text = Array.from({ length: 1500 }, (_, i) => `row ${i}; teh end;`)
    const old = `${text.join("\n")}\n`
    const replaceAll = (client: Client, from: string, to: string) => {
      const matches = client.model.findMatches(
        from,
        true,
        false,
        true,
        null,
        false,
        1e6
      )
      client.editor.pushUndoStop()
      client.editor.executeEdits(
        "test",
        matches.map(({ range }) => ({ range, text: to }))
      )
      client.editor.pushUndoStop()
      expect(matches.length).toBeGreaterThan(1000)
    }
    const cases = [
      ["as many lines as before", "teh", "the"],
      ["more lines", ";", ";\n"],
      ["fewer lines", ";\n", "; "],
      ["every line indented", "row", "    row"],
    ] as const

    test.each(cases)("%s", async (_, from, to) => {
      const { a, b, network } = await pair(old)
      b.editor.focus()
      b.caret = old.indexOf("w 700")
      // At the same moment, someone else types in another place.
      network.paused = true
      b.edit(old.indexOf("w 800"), 0, "X")
      b.edit(b.value.indexOf("900"), 3, "Y")
      replaceAll(a, from, to)
      network.deliver()
      const want = old
        .replaceAll(from, to)
        .replace("w 800", "Xw 800")
        .replace("900", "Y")
      expectText(want, a, b)
      expect(b.value.slice(b.caret, b.caret + 5)).toBe("w 700")
      // One step, and what the other person typed stays.
      await a.model.undo()
      expect(a.model.canUndo()).toBe(false)
      expect(a.value).toContain("roXw 800")
    })

    test.each(cases)("%s, while edits are held", async (_, from, to) => {
      const { a, b } = await pair(old)
      a.caret = old.indexOf("w 700")
      command(a, "compositionStart")
      command(a, "type", { text: "n" })
      b.edit(b.value.indexOf("w 800"), 0, "X")
      b.edit(b.value.indexOf("w 600"), 0, "Y")
      const before = a.value
      replaceAll(a, from, to)
      expect(a.value).toBe(before.replaceAll(from, to))
      command(a, "compositionEnd")
      await pause()
      const want = before
        .replaceAll(from, to)
        .replace("w 800", "Xw 800")
        .replace("w 600", "Yw 600")
      expectText(want, a, b)
    })

    test("from the others, with an answer by a listener", async () => {
      const { a, b } = await pair(`${old}teh|`)
      answerOnce(a, "A")
      replaceAll(b, "teh", "    the")
      await pause()
      const want = `A${old}teh`.replaceAll("teh", "    the")
      expectText(want, a, b)
    })

    test("a new text from the app keeps the carets of the others", async () => {
      const { a, b } = await pair(old)
      b.editor.focus()
      b.caret = old.indexOf("w 700")
      const changed = old.replace("row 3;", "").replace("w 1400", "Y")
      a.model.setValue(changed)
      expectText(changed, a, b)
      expect(b.value.slice(b.caret, b.caret + 5)).toBe("w 700")
    })
  })

  test("by another listener, in answer to an edit from either side", async () => {
    const network = new Client(stateOf("one"))
    const { text } = network
    // One that hears of a change before the binding does, and one after it.
    const model = monaco.editor.createModel("", "plaintext")
    const answer = (when: string, by: string) =>
      model.onDidChangeContent(() => {
        const value = model.getValue()
        if (!value.includes(when) || value.includes(by)) return
        const range = model.getFullModelRange()
        model.applyEdits([{ range: range.collapseToStart(), text: by }])
      })
    const listeners = [answer("a", "A"), answer("x", "X")]
    network.binding.dispose()
    const mismatches: unknown[] = []
    const binding = new MonacoBinding({
      text,
      model,
      onMismatch: (lengths) => mismatches.push(lengths),
    })
    listeners.push(answer("b", "B"), answer("y", "Y"))

    const range = new monaco.Range(1, 2, 1, 2)
    model.applyEdits([{ range, text: "a" }])
    expect(model.getValue()).toBe("Aoane")
    model.applyEdits([{ range, text: "b" }])
    expect(model.getValue()).toBe("BAboane")
    text.insert(text.length, "x")
    await pause()
    expect(model.getValue()).toBe("XBAboanex")
    text.insert(text.length, "y")
    await pause()
    expect(model.getValue()).toBe("YXBAboanexy")
    expect(text.toString()).toBe("YXBAboanexy")
    expect(mismatches).toEqual([])
    binding.dispose()
    for (const listener of listeners) listener.dispose()
    model.dispose()
  })

  test("inside a transaction of the app", async () => {
    const { a, b } = await pair("one two")
    const insert = (offset: number, text: string) =>
      a.model.applyEdits([
        {
          range: monaco.Range.fromPositions(a.model.getPositionAt(offset)),
          text,
        },
      ])
    a.doc.transact(() => {
      insert(0, "A")
      insert(a.value.length, "B")
      insert(5, "C")
      a.doc.getMap("meta").set("x", 1)
    }, "app")
    expectText("Aone CtwoB", a, b)
    a.edit(0, 1, "")
    expectText("one CtwoB", a, b)
  })

  test("in the middle of an edit to the document by others", async () => {
    const { a, b } = await pair("one two")
    // Another part of the app answers from inside a Yjs observer.
    let done = false
    a.text.observe(() => {
      if (done) return
      done = true
      a.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "A" }])
    })
    b.edit(3, 0, "X")
    await pause()
    expectText("AoneX two", a, b)
  })
})

describe("Remote edits", () => {
  test("do not push a caret along that is exactly there", async () => {
    const { a, b } = await pair("one |two")
    b.edit(4, 0, "X")
    expect(a.selections).toEqual([[4, 4]])
    b.edit(0, 0, "Y")
    expect(a.selections).toEqual([[5, 5]])
    b.edit(3, 3, "")
    expectText("Yontwo", a, b)
    expect(a.selections).toEqual([[3, 3]])
  })

  test("leave a selection on the text that it covered", async () => {
    const { a, b } = await pair("one two three")
    for (const backwards of [false, true]) {
      const start = a.value.indexOf("two")
      a.selections = [backwards ? [start + 3, start] : [start, start + 3]]
      b.edit(start + 3, 0, "Y")
      b.edit(start, 0, "X")
      const [[anchor, head]] = a.selections as [[number, number]]
      expect(anchor > head).toBe(backwards)
      expect(
        a.value.slice(Math.min(anchor, head), Math.max(anchor, head))
      ).toBe("two")
    }
  })

  test("in every editor that shows the model", async () => {
    const { a, b } = await pair("one |two")
    const second = a.addEditor()
    second.setPosition({ lineNumber: 1, column: 8 })
    a.selections = [
      [4, 4],
      [2, 1],
    ]
    b.edit(7, 0, "Z")
    b.edit(4, 0, "X")
    b.edit(0, 0, "Y")
    expectText("Yone XtwoZ", a, b)
    expect(second.getPosition()).toMatchObject({ column: 10 })
    expect(a.selections).toEqual([
      [5, 5],
      [3, 2],
    ])
  })

  test("of one update go in at once", async () => {
    const { a, b } = await pair("one two three")
    let events = 0
    a.model.onDidChangeContent(() => events++)
    b.doc.transact(() => {
      b.text.insert(13, "Z")
      b.text.delete(4, 3)
      b.text.insert(0, "X")
    })
    expectText("Xone  threeZ", a, b)
    expect(events).toBe(1)
  })

  test("while the user types, without a pause", async () => {
    const { a, b } = await pair("|\n")
    const typing = type("the quick brown fox")
    for (let i = 0; i < 30; i++) {
      b.edit(b.value.length, 0, "x")
      b.edit(b.value.indexOf("\n"), 0, ".")
      await pause(2)
    }
    await typing
    await frames()
    const [line, rest] = a.value.split("\n")
    expect(line!.replaceAll(".", "")).toBe("the quick brown fox")
    expect(rest).toBe("x".repeat(30))
    expectText(b.value, a, b)
  })
})

describe("Line endings", () => {
  const people = async (text: string, count: number) => {
    const state = stateOf(text)
    const clients = Array.from({ length: count }, () => new Client(state))
    const network = new Network(...clients.map(({ doc }) => doc))
    return { clients, network }
  }

  test("are LF in the model from the start", async () => {
    const { a } = await pair("one")
    a.binding.dispose()
    const model = monaco.editor.createModel("a\r\nb\r\nc", "plaintext")
    const binding = new MonacoBinding({ text: a.text, model })
    expect(model.getEOL()).toBe("\n")
    expect(model.getValue()).toBe("one")
    binding.dispose()
    model.dispose()
  })

  test("a paste with CRLF", async () => {
    const { a, b } = await pair("one |two")
    command(a, "paste", { text: "a\r\nb\rc\r\n" })
    expectText("one a\nb\nc\ntwo", a, b)
  })

  test("model.setValue", async () => {
    const { a, b } = await pair("one\ntwo\nthree")
    a.model.setValue("one\r\ntwo!\r\nthree")
    expectText("one\ntwo!\nthree", a, b)
    expect(a.model.getEOL()).toBe("\n")
    a.model.setValue("")
    expectText("", a, b)
    a.model.setValue("\r\n")
    expectText("\n", a, b)
    await a.model.undo()
    expectText("one\ntwo\nthree", a, b)
  })

  test("a switch of the model to CRLF, also with an edit on top", async () => {
    const { a, b } = await pair("one\ntwo\nthree")
    a.model.setEOL(monaco.editor.EndOfLineSequence.CRLF)
    expect(a.model.getEOL()).toBe("\n")
    expectText("one\ntwo\nthree", a, b)
    a.model.pushEOL(monaco.editor.EndOfLineSequence.CRLF)
    a.edit(4, 0, "X")
    expectText("one\nXtwo\nthree", a, b)
    a.model.pushEditOperations(
      [],
      [{ range: new monaco.Range(3, 1, 3, 1), text: "Y" }],
      () => {
        a.model.setEOL(monaco.editor.EndOfLineSequence.CRLF)
        return null
      }
    )
    expectText("one\nXtwo\nYthree", a, b)
  })

  test("carriage returns in the document at the start", async () => {
    const { clients, network } = await people("a\r\nb\rc\r\r\nd\r", 1)
    expectText("a\nb\nc\n\nd\n", ...clients)
    network.deliver()
  })

  test.each(["X\r\nY", "X\rY", "\r", "\r\r", "\r\n\r"])(
    "carriage returns from a collaborator: %j",
    async (text) => {
      const { clients, network } = await people("one two", 3)
      // Everybody repairs it before they hear of the repairs of the others.
      network.paused = true
      clients[0]!.text.insert(4, text)
      network.deliver()
      const lines = text.replaceAll(/\r\n?/g, "\n")
      expectText(`one ${lines}two`, ...clients)
      expect(clients[1]!.shared).not.toContain("\r")
    }
  )

  test("a CR with text right before it, by someone without a binding", async () => {
    const { clients, network } = await people("one two", 2)
    const [a, b] = clients as [Client, Client]
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(a.doc))
    const text = other.getMap("files").get("main") as Y.Text
    text.insert(3, "\r")
    // Typed at the end of the line, as that person's editor shows it.
    for (const [i, char] of [..." hello"].entries()) text.insert(3 + i, char)
    // Then a letter, and a line break before it.
    text.insert(9, "x")
    text.insert(9, "\n")
    network.paused = true
    for (const { doc } of clients) {
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), network)
    }
    network.deliver()
    expectText("one hello\nx\n two", a, b)
    // Each new line break makes the binding look for spare ones again.
    for (let i = 0; i < 3; i++) b.edit(b.value.length, 0, "\n")
    network.deliver()
    expectText("one hello\nx\n two\n\n\n", a, b)
  })

  test("a CR that arrives in between the edits of others", async () => {
    const { clients, network } = await people("one two", 3)
    const [a, b, c] = clients as [Client, Client, Client]
    network.paused = true
    a.text.insert(3, "\r")
    b.edit(3, 0, "B\n")
    c.edit(3, 0, "\nC")
    b.edit(b.value.length, 0, "!")
    network.deliverOne(a.doc, c.doc)
    network.deliverOne(c.doc, b.doc)
    network.deliver()
    // One line break each, and none lost.
    expect(a.value.match(/\n/g)).toHaveLength(3)
    expect(a.value.replaceAll("\n", "")).toMatch(/^one(BC|CB) two!$/)
    expectText(a.value, a, b, c)
  })
})

describe("Loading", () => {
  test("leaves the caret of an editor at the start", async () => {
    const { a } = await pair("one two")
    expect(a.selections).toEqual([[0, 0]])
  })

  test("replaces what the model had", async () => {
    const { a, b } = await pair("one two three")
    a.binding.dispose()
    a.model.setValue("one 2 three")
    const { text, model } = a
    const binding = new MonacoBinding({ text, model })
    expectText("one two three", a, b)
    binding.dispose()
  })
})

describe("Characters and objects", () => {
  test("an emoji that others split turns into the same in both", async () => {
    const { a, b } = await pair("a😀b|")
    b.text.insert(2, "X")
    expect(a.value).toBe("a\ufffdX\ufffdb")
    expectText(a.value, a, b)
    expect(a.caret).toBe(5)
    b.text.insert(0, "😀😀")
    b.text.delete(1, 2)
    expectText("\ufffd\ufffda\ufffdX\ufffdb", a, b)
  })

  test("half an emoji from an edit in the model", async () => {
    const { a, b } = await pair("ab")
    a.model.applyEdits([
      { range: new monaco.Range(1, 2, 1, 2), text: "\ud83d" },
    ])
    expect(b.value).toBe("a\ufffdb")
    await pause()
    expectText("a\ufffdb", a, b)
    a.model.setValue("a\ude00😀b")
    await pause()
    expectText("a\ufffd😀b", a, b)
    // At the end of a line, and right before a remote edit.
    a.model.setValue("a\ud83d\nb\ud83dc")
    b.edit(5, 0, "X")
    b.edit(2, 0, "Y")
    await pause()
    expectText("a\ufffdY\nb\ufffdXc", a, b)
  })

  test("deleting and replacing emoji", async () => {
    const { a, b } = await pair("a😀😁|b")
    await type("{Backspace}")
    expectText("a😀b", a, b)
    // Shares its first half with the old one.
    a.model.setValue("a😁b")
    expectText("a😁b", a, b)
    await a.model.undo()
    await a.model.undo()
    expectText("a😀😁b", a, b)
  })

  test("half an emoji that others format", async () => {
    const { a, b } = await pair("a😀b😀c")
    b.text.format(1, 1, { bold: true })
    expectText("a\ufffd\ufffdb😀c", a)
    // Where the text is bold already, Yjs reports no change at all.
    b.text.format(0, 7, { bold: true })
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(b.doc))
    const text = other.getMap("files").get("main") as Y.Text
    text.format(0, 7, { bold: null })
    text.format(5, 2, { bold: true })
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(other))
    expect(a.value).toBe(a.shared)
    expect(a.value).toBe("a\ufffd\ufffdb\ufffd\ufffdc")
    expect(a.mismatches).toEqual([])
  })

  test("half an emoji where someone's text came and went", async () => {
    const { a, b, network } = await pair("a😀b|")
    network.paused = true
    b.text.insert(2, "X")
    b.text.delete(2, 1)
    b.edit(0, 0, "Y")
    // Everything at once, as after a time without a connection.
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
    expectText("Ya\ufffd\ufffdb", a, b)
    expect(a.caret).toBe(5)
  })

  test("half an emoji where an object was", async () => {
    const { a, b } = await pair("a😀b|")
    // It is removed before the editor hears of it.
    b.text.insertEmbed(2, { image: "x" })
    expectText("a\ufffd\ufffdb", a, b)
    expect(a.mismatches).toEqual([])
  })

  test("half an emoji where held text came and went", async () => {
    const { a, b } = await pair("a😀b|")
    command(a, "compositionStart")
    b.text.insert(2, "X")
    b.text.delete(2, 1)
    expect(a.value).toBe("a😀b")
    command(a, "compositionEnd")
    await pause()
    expectText("a\ufffd\ufffdb", a, b)
    expect(a.caret).toBe(4)
    expect(a.mismatches).toEqual([])
  })

  test("embedded objects are removed, by everyone at once", async () => {
    const { a, b, network } = await pair("one two")
    network.paused = true
    b.doc.transact(() => {
      b.text.insertEmbed(3, { image: "x" })
      b.text.insertEmbed(3, new Y.Map())
      b.text.insert(0, "X")
    })
    a.edit(7, 0, "!")
    network.deliver()
    expectText("Xone two!", a, b)
    expect(a.text.length).toBe(9)
  })

  test("edits go to the right place after an object was removed", async () => {
    const { a, b, network } = await pair("one two three")
    network.paused = true
    let want = "one two three"
    for (const at of [9, 5, 12, 3, 8, 14, 2, 10]) {
      // By the app itself, so Yjs still knows where the last edits were.
      b.text.insertEmbed(1, { image: "x" })
      b.edit(at, 0, String(at % 10))
      want = want.slice(0, at) + String(at % 10) + want.slice(at)
      expectText(want, b)
    }
    network.deliver()
    expectText(want, a, b)
  })

  test("objects and carriage returns in the document at the start", () => {
    const doc = new Y.Doc()
    const text = new Y.Text("a\rb")
    doc.getMap("files").set("main", text)
    text.insertEmbed(1, { image: "x" })
    const client = new Client(Y.encodeStateAsUpdate(doc))
    expectText("a\nb", client)
  })

  test("formatting changes nothing and stays", async () => {
    const { a, b } = await pair("one two")
    b.text.format(0, 3, { bold: true })
    b.text.insert(3, "X", { color: "red" })
    expectText("oneX two", a, b)
    a.edit(0, 0, "Y")
    a.edit(5, 1, "")
    expectText("YoneXtwo", a, b)
    expect(a.text.toDelta()).toContainEqual({
      insert: "X",
      attributes: expect.objectContaining({ color: "red" }) as unknown,
    })
  })

  test("a byte order mark and odd line separators stay", async () => {
    const { a, b } = await pair("\ufeffone\u2028two\u0085\f")
    a.edit(2, 0, "X")
    expectText("\ufeffoXne\u2028two\u0085\f", a, b)
  })
})

describe("Safety net", () => {
  /** An edit that the binding takes for its own. Only a bug can do this. */
  const missEdit = (client: Client, offset: number, text: string) =>
    client.doc.transact(() => client.text.insert(offset, text), client.binding)

  test("the shared text wins, and the caret stays near", async () => {
    const { a, b } = await pair("one two| three")
    missEdit(a, 0, "XY")
    expect(a.value).toBe("XYone two three")
    expect(a.shared).toBe("XYone two three")
    expect(a.selections).toEqual([[9, 9]])
    expect(a.mismatches).toEqual([{ expected: 13, shared: 15 }])
    // Also if nothing is right in what the binding remembers.
    Object.assign(a.binding, { held: [{ offset: 99, length: 9, text: "?" }] })
    b.edit(14, 0, "?")
    b.edit(14, 1, "")
    expect(a.value).toBe("XYone two three")
    // All is well again.
    a.mismatches.length = 0
    a.edit(9, 0, "!")
    b.edit(0, 2, "")
    expectText("one two! three", a, b)
  })

  test("a caret inside the difference does not go to its start", async () => {
    const { a } = await pair("one t|wo three")
    a.doc.transact(() => {
      a.text.delete(4, 3)
      a.text.insert(4, "2222")
    }, a.binding)
    expect(a.value).toBe("one 2222 three")
    expect(a.selections).toEqual([[5, 5]])
  })

  test("while the user composes", async () => {
    const { a, b } = await pair("one two| three")
    command(a, "compositionStart")
    command(a, "compositionType", {
      text: "ni",
      replacePrevCharCnt: 0,
      replaceNextCharCnt: 0,
      positionDelta: 0,
    })
    missEdit(a, 0, "XY")
    b.edit(b.value.length, 0, "!")
    expect(a.value).toBe("one twoni three")
    expect(a.mismatches).toEqual([{ expected: 15, shared: 17 }])
    command(a, "compositionEnd")
    await pause()
    a.mismatches.length = 0
    expectText("XYone twoni three!", a, b)
  })
})

describe("Dependencies", () => {
  test("Monaco has what `src/monaco.ts` says", () => {
    // Does not compile if a type does not fit.
    const types = (
      model: monaco.editor.ITextModel,
      editor: monaco.editor.ICodeEditor
    ): [Model, Editor] => [model, editor]
    expect(types).toBeTypeOf("function")
    const { editor } = monaco
    expect({ LF, LF_SEQUENCE, NEVER_GROWS, ABOVE, BELOW }).toEqual({
      LF: editor.EndOfLinePreference.LF,
      LF_SEQUENCE: editor.EndOfLineSequence.LF,
      NEVER_GROWS: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      ABOVE: editor.ContentWidgetPositionPreference.ABOVE,
      BELOW: editor.ContentWidgetPositionPreference.BELOW,
    })
  })
})
