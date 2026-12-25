/**
 * The tests for input methods in docs/spikes/S3-ime.md. Each of Monaco's two
 * input modes has its own file, so that they run at the same time.
 */
import { describe, expect, test, vi } from "vitest"
import { commands } from "vitest/browser"

import {
  expectText,
  frames,
  input,
  monaco,
  pair,
  type Client,
  person,
} from "./client.ts"

declare module "vitest/browser" {
  interface BrowserCommands {
    showOtherTab: () => Promise<void>
  }
}

const START = "one\ntwo\nAAA|BBB\nfour\nfive"
/** Where the composed text starts. */
const C = START.indexOf("|")

/** What the input method shows before and after the remote edit. */
const compositions = [
  {
    name: "pinyin",
    before: ["n", "ni"],
    after: ["ni h", "ni hao"],
    commit: "你好",
  },
  {
    name: "pinyin, edit just before the commit",
    before: ["n", "ni", "ni h", "ni hao"],
    after: [],
    commit: "你好",
  },
  {
    name: "kana to kanji",
    before: ["に", "にほ"],
    after: ["にほん", "にほんご", "日本語"],
    commit: "日本語",
  },
  { name: "cancelled", before: ["n", "ni"], after: ["ni h"], commit: "" },
]

interface Case {
  name: string
  /** The other person's edit. The composed text has `n` characters now. */
  edit?: (n: number) => [offset: number, length: number, text: string]
  /** What the user meant, with `|` for the caret. `c` is the composed text. */
  want: (c: string) => string
}
const line = (text: string) => `one\ntwo\n${text}\nfour\nfive`

/** The rows of the results table, except the one with 40 edits. */
const cases: Case[] = [
  { name: "no remote edit", want: (c) => line(`AAA${c}|BBB`) },
  {
    name: "insert on an earlier line",
    edit: () => [1, 0, "X"],
    want: (c) => `oXne\ntwo\nAAA${c}|BBB\nfour\nfive`,
  },
  {
    name: "new line above",
    edit: () => [4, 0, "X\n"],
    want: (c) => `one\nX\ntwo\nAAA${c}|BBB\nfour\nfive`,
  },
  {
    name: "insert on a later line",
    edit: (n) => [C + n + 5, 0, "X"],
    want: (c) => `one\ntwo\nAAA${c}|BBB\nfXour\nfive`,
  },
  {
    name: "same line, before it",
    edit: () => [9, 0, "X"],
    want: (c) => line(`AXAA${c}|BBB`),
  },
  {
    name: "same line, after it",
    edit: (n) => [C + n + 2, 0, "X"],
    want: (c) => line(`AAA${c}|BBXB`),
  },
  // Once nothing is left of the word, the caret is before what others typed.
  {
    name: "exactly at its start",
    edit: () => [C, 0, "X"],
    want: (c) => line(c ? `AAAX${c}|BBB` : "AAA|XBBB"),
  },
  {
    name: "exactly at its end",
    edit: (n) => [C + n, 0, "X"],
    want: (c) => line(`AAA${c}|XBBB`),
  },
  {
    name: "inside it",
    edit: () => [C + 1, 0, "X"],
    want: (c) => line(`AAA${c}|XBBB`),
  },
  {
    name: "delete the character before it",
    edit: () => [C - 1, 1, ""],
    want: (c) => line(`AA${c}|BBB`),
  },
  {
    name: "delete the character after it",
    edit: (n) => [C + n, 1, ""],
    want: (c) => line(`AAA${c}|BB`),
  },
  {
    name: "delete the composed text",
    edit: (n) => [C, n, ""],
    want: (c) => line(`AAA${c}|BBB`),
  },
  {
    name: "delete it and both neighbours",
    edit: (n) => [C - 1, n + 2, ""],
    want: (c) => line(`AA${c}|BB`),
  },
  {
    name: "join the line with the one above",
    edit: () => [7, 1, ""],
    want: (c) => `one\ntwoAAA${c}|BBB\nfour\nfive`,
  },
  {
    name: "split the line before it",
    edit: () => [9, 0, "\n"],
    want: (c) => line(`A\nAA${c}|BBB`),
  },
  {
    name: "split the line at its end",
    edit: (n) => [C + n, 0, "\n"],
    want: (c) => line(`AAA${c}|\nBBB`),
  },
]

/** Text, agreement and caret. `marked` has `|` where the caret should be. */
function expectMarked(marked: string, a: Client, b: Client) {
  expectText(marked.replace("|", ""), a, b)
  expect(a.selections).toEqual([[marked.indexOf("|"), marked.indexOf("|")]])
}

export function testInput(editContext: boolean): void {
  const start = () => pair(START, { editContext })
  const composing = async (...steps: string[]) => {
    for (const step of steps) await input.compose(step)
  }

  describe.each(compositions)("$name", ({ before, after, commit }) => {
    const finish = async () => {
      await composing(...after)
      if (commit) await input.insert(commit)
      else await input.cancel()
      await frames()
    }

    test.each(cases)("$name", async ({ edit, want }) => {
      const { a, b } = await start()
      await composing(...before)
      const composed = before.at(-1)!
      expect(a.value).toBe(START.replace("|", composed))
      if (edit) b.edit(...edit(composed.length))
      await frames()
      expect(a.value, "held").toBe(START.replace("|", composed))
      await finish()
      expectMarked(want(commit), a, b)

      if (!commit) {
        // Nothing of the cancelled word gets in the way of what comes next.
        await input.insert("z")
        expectMarked(want("").replace("|", "z|"), a, b)
        return
      }
      // The whole word is one step, and undo leaves the other's edit alone.
      await a.model.undo()
      expectText(want("").replace("|", ""), a, b)
      expect(a.model.canUndo()).toBe(false)
      await a.model.redo()
      expectText(want(commit).replace("|", ""), a, b)
      expect(a.caret).toBe(want(commit).indexOf("|"))
    })

    test("40 edits, 5 ms apart, in changing places", async () => {
      const { a, b } = await start()
      await composing(...before)
      const typing = async () => {
        for (let i = 0; i < 40; i++) {
          const place = [C - 1, C, C + 1, C + 2, 1, b.value.length]
          b.edit(place[i % place.length]!, 0, "x")
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
      }
      await Promise.all([typing(), finish()])
      await frames()
      expect(a.value.match(/x/g)).toHaveLength(40)
      expect(a.value.replaceAll("x", "")).toBe(START.replace("|", commit))
      expect(a.value).toContain(commit)
      expectText(b.value, a, b)
      expect(a.value.slice(0, a.caret).replaceAll("x", "")).toBe(
        START.slice(0, C) + commit
      )
    })
  })

  describe("the hold ends", () => {
    const held = async () => {
      const people = await start()
      await composing("n", "ni")
      people.b.edit(9, 0, "X")
      expect(people.a.value).toBe(line("AAAniBBB"))
      return people
    }
    const released = line("AXAAniBBB")

    test("when the focus moves to another element", async () => {
      const { a, b } = await held()
      const button = document.body.appendChild(document.createElement("button"))
      button.focus()
      await frames()
      button.remove()
      expectText(released, a, b)
    })

    test("when another tab comes to the front", async ({ skip }) => {
      const { a, b } = await held()
      const left = vi.fn<() => void>()
      window.addEventListener("blur", left, { once: true })
      await commands.showOtherTab()
      await frames()
      skip(left.mock.calls.length === 0, "needs CHANNEL=chromium")
      expectText(released, a, b)
    })

    test("when the editor is disposed of", async () => {
      const { a, b } = await held()
      a.editor.dispose()
      await frames()
      expectText(released, a, b)
    })

    test("when the editor is detached, and the other edits go on", async () => {
      const { a, b } = await held()
      a.detach()
      await frames()
      expectText(released, a, b)
      b.edit(0, 0, "Y")
      expectText(`Y${released}`, a, b)
    })

    test("when the editor shows another model", async () => {
      const { a, b } = await held()
      const other = monaco.editor.createModel("other", "plaintext")
      a.editor.setModel(other)
      await frames()
      expectText(released, a, b)
      b.edit(0, 0, "Y")
      await input.cancel()
      expect(other.getValue()).toBe("other")
      expectText(`Y${released}`, a, b)
      a.editor.setModel(a.model)
      other.dispose()
    })

    test("when the model is disposed of", async () => {
      const { a, b } = await held()
      a.model.dispose()
      await frames()
      expect(a.shared).toBe(released)
      b.edit(0, 0, "Y")
      expect(a.shared).toBe(`Y${released}`)
    })

    test("at once, when the binding is disposed of", async () => {
      const { a, b } = await held()
      a.binding.dispose()
      expectText(released, a, b)
      await input.insert("你")
      expect(b.value).toBe(released)
    })

    test("not when the next word starts before the edits went in", async () => {
      const { a, b } = await held()
      await Promise.all([input.insert("你"), input.compose("h")])
      b.edit(9, 0, "Y")
      await composing("ha", "hao")
      expect(a.value).not.toContain("Y")
      await input.insert("好")
      expectMarked(line("AYXAA你好|BBB"), a, b)
    })
  })

  test("after 2 seconds, edits on other lines go in", async () => {
    const { a, b } = await start()
    await composing("n", "ni")
    b.edit(1, 0, "Z")
    // At the very start of the line.
    b.edit(9, 0, "X")
    // Joins the line of the caret with the one after it.
    b.edit(b.value.indexOf("\nfour"), 1, "")
    await new Promise((resolve) => setTimeout(resolve, 1400))
    expect(a.value).toBe(line("AAAniBBB"))
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(a.value).toBe("oZne\ntwo\nAAAniBBB\nfour\nfive")
    await composing("ni h")
    await input.insert("你好")
    expectMarked("oZne\ntwo\nXAAA你好|BBBfour\nfive", a, b)
    await a.model.undo()
    expectText("oZne\ntwo\nXAAABBBfour\nfive", a, b)
    expect(a.model.canUndo()).toBe(false)
  })

  test("every 2 seconds, but not on the line of any caret", async () => {
    const { a, b } = await start()
    a.selections = [
      [C, C],
      [17, 17],
    ]
    await composing("n", "ni")
    b.edit(b.value.indexOf("fo"), 0, "X")
    b.edit(b.value.length, 0, "\nsix")
    await new Promise((resolve) => setTimeout(resolve, 2200))
    expect(a.value).toBe("one\ntwo\nAAAniBBB\nfoniur\nfive\nsix")
    b.edit(b.value.length, 0, "\nseven")
    await new Promise((resolve) => setTimeout(resolve, 2200))
    expect(a.value).toBe("one\ntwo\nAAAniBBB\nfoniur\nfive\nsix\nseven")
    await input.insert("你")
    expectText("one\ntwo\nAAA你BBB\nXfo你ur\nfive\nsix\nseven", a, b)
  })

  // With a textarea, Monaco goes on drawing at the old line number, and throws
  // if there is no such line any more.
  test.each([
    { name: "new", edit: [4, 0, "X\n"], want: "one\nX\ntwo\nAAA你好|BBB" },
    { name: "removed", edit: [0, 4, ""], want: "two\nAAA你好|BBB" },
  ] as const)(
    "after 2 seconds, $name lines above still wait",
    async ({ edit, want }) => {
      const { a, b } = await pair("one\ntwo\nAAA|BBB", { editContext })
      await composing("n", "ni")
      b.edit(edit[0], edit[1], edit[2])
      await new Promise((resolve) => setTimeout(resolve, 2400))
      await composing("ni h")
      expect(a.value).toBe("one\ntwo\nAAAni hBBB")
      await input.insert("你好")
      expectMarked(want, a, b)
    }
  )

  test("several words without a pause, with an edit held for each", async () => {
    for (let round = 0; round < 5; round++) {
      const { a, b } = await start()
      const sent: Promise<void>[] = []
      for (const [part, word] of [
        ["ㅎ", "하"],
        ["ㄱ", "그"],
        ["n", "你"],
        ["h", "好"],
      ]) {
        sent.push(input.compose(part!))
        sent.push(Promise.resolve().then(() => b.edit(9, 0, ".")))
        sent.push(input.compose(`${part}x`), input.insert(word!))
      }
      await Promise.all(sent)
      await frames()
      expectMarked(line("A....AA하그你好|BBB"), a, b)
    }
  })

  test("the next word goes right after the last, before held text", async () => {
    const { a, b } = await start()
    await composing("n", "ni")
    b.edit(b.value.indexOf("BBB"), 0, "X")
    await Promise.all([input.insert("你"), input.compose("h")])
    // On a slow computer, the edit gets in between the two words. That is
    // allowed, but then it has to stay behind the second.
    expect([line("AAA你hBBB"), line("AAA你hXBBB")]).toContain(a.value)
    await input.insert("好")
    expectMarked(line("AAA你好|XBBB"), a, b)
  })

  test("typing between remote edits, without a pause", async () => {
    for (let round = 0; round < 5; round++) {
      const { a, b } = await start()
      b.edit(9, 0, "X")
      const first = input.insert("a")
      b.edit(9, 0, "Y")
      await Promise.all([first, input.insert("b")])
      expectMarked(line("AYXAAab|BBB"), a, b)
    }
  })

  test("several carets", async () => {
    const { a, b } = await start()
    a.selections = [
      [C, C],
      [17, 17],
    ]
    await composing("n", "ni")
    b.edit(9, 0, "X")
    b.edit(b.value.indexOf("five"), 0, "Y")
    await composing("ni h")
    await input.insert("你")
    expectText("one\ntwo\nAXAA你BBB\nfo你ur\nYfive", a, b)
    expect(a.selections).toEqual([
      [13, 13],
      [20, 20],
    ])
    await a.model.undo()
    expectText("one\ntwo\nAXAABBB\nfour\nYfive", a, b)
  })

  test("over a selection", async () => {
    const { a, b } = await start()
    a.selections = [[9, 13]]
    await composing("n", "ni")
    b.edit(1, 0, "Z")
    b.edit(10, 0, "X")
    await composing("ni h")
    await input.insert("你好")
    expectMarked("oZne\ntwo\nAX你好|B\nfour\nfive", a, b)
    await a.model.undo()
    expectText("oZne\ntwo\nAXAABBB\nfour\nfive", a, b)
  })

  test("each word is an undo step, apart from what is typed", async () => {
    for (const others of [false, true]) {
      const { a, b } = await start()
      for (const action of [
        () => input.insert("a"),
        () => input.insert("b"),
        () => composing("n", "ni"),
        () => input.insert("你"),
        () => input.insert("c"),
        () => input.insert("d"),
        () => composing("h", "ha"),
        () => input.insert("好"),
        () => composing("m"),
        () => input.insert("吗"),
      ]) {
        await action()
        if (others) b.edit(0, 0, "X")
      }
      await frames()
      const theirs = others ? "X".repeat(10) : ""
      for (const typed of [
        "ab你cd好吗",
        "ab你cd好",
        "ab你cd",
        "ab你",
        "ab",
        "",
      ]) {
        expectText(theirs + line(`AAA${typed}BBB`), a, b)
        await a.model.undo()
      }
      expect(a.model.canUndo()).toBe(false)
    }
  })

  test("undo and redo do nothing while composing", async () => {
    const { a, b } = await start()
    await input.insert("a")
    await composing("n", "ni")
    b.edit(9, 0, "X")
    await a.model.undo()
    await a.model.redo()
    expect(a.value).toBe(line("AAAaniBBB"))
    await input.insert("你")
    expectMarked(line("AXAAa你|BBB"), a, b)
  })

  test("the others see each step at once, and the caret in it", async () => {
    const { a, b } = await start()
    await composing("n", "ni")
    b.edit(9, 0, "XY")
    b.edit(1, 0, "Z")
    await composing("ni h")
    expect(b.value).toBe("oZne\ntwo\nAXYAAni hBBB\nfour\nfive")
    // Drawn for the other person right after the composed text.
    a.awareness.setLocalStateField("user", { ...person, name: "Ada", color: 1 })
    await frames(3)
    const [caret] = b.model
      .getAllDecorations()
      .filter((d) => d.options.beforeContentClassName?.includes("remote"))
    expect(b.model.getOffsetAt(caret!.range.getStartPosition())).toBe(
      b.value.indexOf("BBB")
    )
    await input.insert("你")
    expectText("oZne\ntwo\nAXYAA你BBB\nfour\nfive", a, b)
  })

  test("a composition the model's owner replaces", async () => {
    const { a, b } = await start()
    await composing("n", "ni")
    b.edit(9, 0, "X")
    a.model.setValue("new\r\ntext\n\n\n")
    await frames()
    await input.cancel()
    await frames()
    // Held text is never lost, and stays on its line.
    expect(a.value).toBe("new\ntext\nX\n\n")
    expectText(b.value, a, b)
  })

  test("uses the input mode it is meant for", async () => {
    const { a } = await start()
    const has = (selector: string) => a.host.querySelector(selector) !== null
    expect(has(".native-edit-context")).toBe(editContext)
    expect(has("textarea.inputarea")).toBe(!editContext)
  })
}
