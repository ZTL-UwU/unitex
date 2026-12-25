import { readdirSync, readFileSync } from "node:fs"

import { expect, test } from "vitest"

import { fontFamilies } from "../src/font-names.ts"
import { safeMarkdown } from "../src/markdown.ts"
import { isTinymistWorker, tinymistWorkerPolicy } from "../src/policy.ts"
import { changeBetween, Lines } from "../src/positions.ts"
import { callOf, completionsOf } from "../src/translate.ts"
import { Place } from "../src/place.ts"
import { packageFileIn, pathOf, uriInPackage, uriOf } from "../src/uris.ts"

test("lines end where Typst ends them", () => {
  const lines = new Lines("a\nb\r\nc\u2028😀d")
  expect(lines.positionAt(0)).toEqual({ line: 0, character: 0 })
  expect(lines.positionAt(1)).toEqual({ line: 0, character: 1 })
  expect(lines.positionAt(5)).toEqual({ line: 2, character: 0 })
  expect(lines.positionAt(9)).toEqual({ line: 3, character: 2 })
  for (const offset of [0, 1, 2, 5, 6, 7, 9, 10]) {
    expect(lines.offsetAt(lines.positionAt(offset))).toBe(offset)
  }
})

test("finds the smallest change that Tinymist can take", () => {
  const change = (before: string, after: string) => {
    const change = changeBetween(before, after)
    if (!change) return null
    const { from, to, text } = change
    expect(before.slice(0, from) + text + before.slice(to)).toBe(after)
    return [before.slice(from, to), text]
  }
  expect(change("abc", "abc")).toBeNull()
  expect(change("abc", "abxc")).toEqual(["", "x"])
  expect(change("aaa", "aaaa")).toEqual(["", "a"])
  expect(change("abc", "")).toEqual(["abc", ""])
  expect(change("one two", "one 2 two")).toEqual(["", "2 "])
  // These two share their first half, and the next two their second one.
  expect(change("a😀b", "a😁b")).toEqual(["😀", "😁"])
  expect(change("a\u{1F600}b", "a\u{1FA00}b")).toEqual([
    "\u{1F600}",
    "\u{1FA00}",
  ])
  expect(change("a\r\nb", "a\r\r\nb")).toEqual(["\r\n", "\r\r\n"])
  expect(change("a\rb", "a\r\nb")).toEqual(["\r", "\r\n"])
})

test("paths survive as URIs", () => {
  for (const path of ["main.typ", "é b/#1?/100%.typ", "a+b&c/日本.bib"]) {
    expect(pathOf(uriOf(path))).toBe(path)
    expect(packageFileIn(uriInPackage("@preview/cetz:0.3.4", path))).toEqual({
      name: "@preview/cetz:0.3.4",
      path,
    })
  }
  expect(pathOf("untitled::packages/@preview/a:1.0.0/lib.typ")).toBeNull()
  expect(packageFileIn(uriOf("packages/@preview/a:1.0.0/lib.typ"))).toBeNull()
})

test("leaves nothing in Markdown that loads or runs", () => {
  const cases: [string, string][] = [
    [
      "See ![a cat](https://evil.test/cat.png)!",
      "See [a cat](https://evil.test/cat.png)!",
    ],
    ["![x][ref]\n\n[ref]: data:image/png;base64,AA", "[x][ref]"],
    ["`![x](https://evil.test)`", "`[x](https://evil.test)`"],
    ['<img src="https://evil.test/x.png" onerror="alert(1)">Hi', "Hi"],
    ["<script>alert(1)</script>", "alert(1)"],
    ["a <b>bold</b> <!-- no --> 1 < 2", "a bold  1 &lt; 2"],
    ["[run](command:evil) [js](javascript:alert(1))", "run js)"],
    ["[docs](https://typst.app/docs)", "[docs](https://typst.app/docs)"],
    ["<https://typst.app>", "https://typst.app"],
    ["## Example\n\ntext", "**Example**\n\ntext"],
    ["at most `{45pt}`", "at most `45pt`"],
    [
      "```typ\n// <b> stays\n#let x = `<i>`\n```",
      "```typst\n// <b> stays\n#let x = `<i>`\n```",
    ],
  ]
  for (const [before, after] of cases) {
    expect(safeMarkdown(before), before).toBe(after)
  }
  expect(safeMarkdown({ kind: "plaintext", value: "![a](b) <i>" })).toBe(
    "\\!\\[a\\]\\(b\\) \\<i\\>"
  )
})

const place = (marked: string) => {
  const column = marked.indexOf("|") + 1
  const text = marked.replace("|", "")
  const more = () => `${text}\nmore`
  return new Place({ line: 1, column, lineText: text, text: more })
}
const range = (start: number, end: number, line = 0) => ({
  start: { line, character: start },
  end: { line, character: end },
})

test("replaces the same text for all items", () => {
  const answer = completionsOf(
    [
      { label: "all", textEdit: { newText: "ALL", range: range(0, 6) } },
      {
        label: "word",
        insertTextFormat: 2,
        textEdit: { newText: "w(${1:})", range: range(2, 4) },
      },
      // A server must not do this, but it happens with an open string.
      { label: "far", textEdit: { newText: "", range: range(0, 1, 1) } },
    ],
    place("a$wo|}x")
  )!
  expect(answer).toMatchObject({ from: 1, to: 7 })
  expect(answer.items).toMatchObject([
    { label: "all", insert: "ALL" },
    { label: "word", insert: "a\\$w(${1:})\\}x", filter: "a$word" },
  ])
})

test("plain text is no snippet", () => {
  const items = (newText: string) =>
    completionsOf(
      [
        {
          label: "a",
          insertTextFormat: 2,
          textEdit: { newText, range: range(0, 0) },
        },
      ],
      place("|")
    )!.items
  expect(items("alpha")).toMatchObject([{ isSnippet: false }])
  expect(items("f(${1:})")).toMatchObject([{ isSnippet: true }])
})

test("takes the places of parameters as text or as offsets", () => {
  const label = "f(a: int, ba: int) -> str"
  const call = (parameters: (string | [number, number])[]) =>
    callOf({
      signatures: [
        { label, parameters: parameters.map((label) => ({ label })) },
      ],
      activeParameter: 1,
    })!
  const found = [
    { start: 2, end: 4 },
    { start: 10, end: 13 },
  ]
  expect(call(["a:", "ba:"])).toMatchObject({ parameters: found, active: 1 })
  expect(call([[2, 4], [10, 13]])).toMatchObject({ parameters: found }) // prettier-ignore
  expect(callOf(null)).toBeNull()
})

test("reads the families of fonts", () => {
  const folder = new URL(
    "../node_modules/@unitex/compiler-typst/fonts/",
    import.meta.url
  )
  const families = readdirSync(folder)
    .filter((name) => /^(?:DejaVu|Libertinus)/.test(name))
    .flatMap((name) => fontFamilies(readFileSync(new URL(name, folder))))
  expect(new Set(families)).toEqual(
    new Set(["DejaVu Sans Mono", "Libertinus Serif"])
  )
  const font = readFileSync(new URL("DejaVuSansMono.ttf", folder))
  expect(fontFamilies(font.subarray(0, 200))).toEqual([])
  expect(fontFamilies(new Uint8Array(3))).toEqual([])
})

test("the worker gets its own policy", () => {
  expect(isTinymistWorker("/assets/tinymist-worker-B4_x-1.js")).toBe(true)
  expect(isTinymistWorker("/assets/typst-worker-B4.js")).toBe(false)
  expect(tinymistWorkerPolicy).not.toContain("'unsafe-eval'")
  expect(tinymistWorkerPolicy).not.toContain("connect-src")
})
