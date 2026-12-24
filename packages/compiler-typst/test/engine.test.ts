import { readdirSync, readFileSync } from "node:fs"
import { gzipSync } from "node:zlib"

import type { Diagnostic } from "@unitex/compiler-api"
import { projectPath, type Bytes, type FileChange } from "@unitex/project-model"
import { beforeAll, describe, expect, test } from "vitest"

import { Engine } from "../src/engine.ts"
import { tar } from "./tar.ts"

/*
 * The engine with the real compiler, but without a browser. e2e/typst.spec.ts
 * runs the whole driver in one.
 */

const main = projectPath("main.typ")
const root = new URL("..", import.meta.url).pathname
const wasm = `${root}node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm`

let module: WebAssembly.Module
let fonts: Bytes[]

beforeAll(async () => {
  module = await WebAssembly.compile(readFileSync(wasm))
  fonts = readdirSync(`${root}fonts`)
    .filter((name) => /\.[ot]tf$/.test(name))
    .map((name) => new Uint8Array(readFileSync(`${root}fonts/${name}`)))
})

const write = (path: string, text: string): FileChange => ({
  type: "write",
  path: projectPath(path),
  content: { kind: "text", text },
})

const start = () => Engine.start(module, fonts)

const build = (engine: Engine, changes: FileChange[], full = false) =>
  engine.build({ changes, main, output: "vector", full })

/** The diagnostics of a project with these files. */
async function check(files: Record<string, string>): Promise<Diagnostic[]> {
  const engine = await start()
  const changes = Object.entries(files).map(([path, text]) => write(path, text))
  return (await build(engine, changes)).diagnostics
}

const archive = (files: Record<string, string>) =>
  new Uint8Array(gzipSync(tar(files)))

const greet = "@preview/greet:1.0.0"
const greetArchive = archive({
  "typst.toml":
    '[package]\nname = "greet"\nversion = "1.0.0"\nentrypoint = "src/lib.typ"\n',
  "./src/lib.typ":
    '#let greet(name) = [Hello #name]\n/* é😀 */ #let broken(x) = x + "a"\n',
})

describe("places", () => {
  test("columns count UTF-16 code units, from 1", async () => {
    const [item] = await check({ "main.typ": "first\né😀中文 #nosuch end" })
    expect(item).toMatchObject({
      severity: "error",
      message: "unknown variable: nosuch",
      file: { in: "project", path: "main.typ" },
      // é is 1, 😀 is 2, 中文 is 2, then a space and "#".
      range: { line: 2, column: 8, endLine: 2, endColumn: 14 },
    })
  })

  // Typst ends a line at each of these, and Monaco only at the first three.
  test.each([
    ["LF", "\n", 2],
    ["CRLF", "\r\n", 2],
    ["CR", "\r", 2],
    ["vertical tab", "\v", 1],
    ["form feed", "\f", 1],
    ["next line", "\u0085", 1],
    ["line separator", "\u2028", 1],
    ["paragraph separator", "\u2029", 1],
  ])("lines are those of the editor after %s", async (_, end, line) => {
    const before = `ab${end}`
    const [item] = await check({ "main.typ": `${before}#nosuch` })
    const column = line === 1 ? before.length + 2 : 2
    expect(item!.range).toMatchObject({ line, column })
  })

  test("a range can go over several lines", async () => {
    const [item] = await check({ "main.typ": '#("😀" +\n(1cm,\n2))' })
    expect(item!.range).toEqual({
      line: 1,
      column: 3,
      endLine: 3,
      endColumn: 3,
    })
  })

  test("names a file in a folder without a leading slash", async () => {
    const [item] = await check({
      "main.typ": '#include "chapters/a.typ"',
      "chapters/a.typ": "#nosuch",
    })
    expect(item!.file).toEqual({ in: "project", path: "chapters/a.typ" })
  })
})

describe("messages", () => {
  test("a missing file is not found, and not denied", async () => {
    // What typst.ts says is "failed to load file (access denied)", because it
    // cannot say anything else. The Typst command line says "file not found".
    const items = await check({ "main.typ": 'A\n#include "missing.typ"' })
    expect(items).toMatchObject([
      { message: "file not found", range: { line: 2, column: 10 } },
    ])
  })

  test("a file can be added after it was missing", async () => {
    const engine = await start()
    await build(engine, [write("main.typ", '#include "a.typ"')])
    const { diagnostics, data } = await build(engine, [write("a.typ", "Here")])
    expect(diagnostics).toEqual([])
    expect(data).not.toBeNull()
  })

  test("says so if the main file is gone", async () => {
    const engine = await start()
    await build(engine, [write("main.typ", "A")])
    const { diagnostics } = await build(engine, [
      { type: "delete", path: main },
    ])
    expect(diagnostics).toMatchObject([
      { message: "main file not found: main.typ", file: null, range: null },
    ])
  })

  test("hints are apart from the message", async () => {
    const [item] = await check({ "main.typ": "$a b$\n$ab$" })
    expect(item!.message).toBe("unknown variable: ab")
    expect(item!.hints).toHaveLength(1)
    expect(item!.hints[0]).toMatch(/^if you meant to display multiple letters/)
  })

  test("the way to an error becomes hints with their places", async () => {
    const items = await check({
      "main.typ": '#import "lib/a.typ": f\n\n#f(1)',
      "lib/a.typ": '#let f(x) = x + "a"',
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      file: { path: "lib/a.typ" },
      hints: ["while calling f (main.typ:3)"],
    })
  })

  test("a successful build has its warnings", async () => {
    const items = await check({ "main.typ": '#set text(font: "Nope")\nHi' })
    expect(items).toMatchObject([
      { severity: "warning", message: "unknown font family: nope" },
    ])
  })
})

describe("packages", () => {
  const importing = write(
    "main.typ",
    '#import "@preview/greet:1.0.0": *\n#greet("you")'
  )

  test("a missing one is named, at its import", async () => {
    const engine = await start()
    const { diagnostics, data } = await build(engine, [importing])
    expect(data).toBeNull()
    expect(diagnostics).toMatchObject([
      {
        file: { in: "project", path: "main.typ" },
        range: { line: 1, column: 9 },
        missing: { kind: "package", name: greet },
      },
    ])
  })

  test("the same files build once it is there", async () => {
    const engine = await start()
    await build(engine, [importing])
    // typst.ts remembers the miss. Building twice makes sure that it does.
    await build(engine, [])
    const refused = await engine.addPackages([
      { name: greet, data: greetArchive },
    ])
    expect(refused).toEqual([])
    const { diagnostics, data } = await build(engine, [])
    expect(diagnostics).toEqual([])
    expect(data).not.toBeNull()
  })

  test("their files are not files of the project", async () => {
    const engine = await start()
    await engine.addPackages([{ name: greet, data: greetArchive }])
    const { diagnostics } = await build(engine, [
      write("main.typ", '#import "@preview/greet:1.0.0": *\n#broken(1)'),
      // The same path as in the package.
      write("src/lib.typ", "Not this"),
    ])
    expect(diagnostics).toMatchObject([
      {
        file: { in: "toolchain", name: `${greet}/src/lib.typ` },
        range: { line: 2, column: 28 },
        hints: ["while calling broken (main.typ:2)"],
      },
    ])
  })

  test("a damaged archive is refused and leaves the rest alone", async () => {
    const engine = await start()
    const refused = await engine.addPackages([
      { name: "@preview/bad:1.0.0", data: greetArchive.slice(0, 80) },
      { name: greet, data: greetArchive },
    ])
    expect(refused).toEqual([
      { name: "@preview/bad:1.0.0", problem: "damaged" },
    ])
    expect((await build(engine, [importing])).diagnostics).toEqual([])
  })
})

describe("output", () => {
  test("a preview after the first says only what changed", async () => {
    const engine = await start()
    const text = "#lorem(2000)\n"
    const first = (await build(engine, [write("main.typ", text)])).data!
    const second = (await build(engine, [write("main.typ", `${text}A`)])).data!
    const full = (await build(engine, [], true)).data!
    expect(second.length).toBeLessThan(first.length / 2)
    expect(full.length).toBeGreaterThan(second.length * 2)
  })

  test("a PDF is of the files that were built", async () => {
    const engine = await start()
    await build(engine, [write("main.typ", "A")])
    const { data } = await engine.build({
      changes: [],
      main,
      output: "pdf",
      full: false,
    })
    expect(new TextDecoder().decode(data!.slice(0, 5))).toBe("%PDF-")
  })
})
