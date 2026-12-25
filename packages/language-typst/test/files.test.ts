import { gzipSync } from "node:zlib"

import { tar } from "@unitex/compiler-typst/test-archives"
import { projectPath } from "@unitex/project-model"
import { afterEach, expect, test, vi } from "vitest"

import { Lines } from "../src/positions.ts"
import type { BrowserServer, ServerHost } from "../src/worker-client.ts"
import {
  complete,
  localServer,
  open,
  placeIn,
  setText,
  type Opened,
  type Sent,
} from "./harness.ts"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** What a server has after these messages, as the protocol says. */
function filesAfter(sent: Sent[]): Record<string, string> {
  const files = new Map<string, { text: string; version: number }>()
  for (const { method, params } of sent) {
    const { uri, version, text } = params.textDocument ?? {}
    if (method === "textDocument/didOpen") {
      expect(files.has(uri), `${uri} is open already`).toBe(false)
      files.set(uri, { text, version })
    } else if (method === "textDocument/didClose") {
      expect(files.delete(uri), uri).toBe(true)
    } else if (method === "textDocument/didChange") {
      const file = files.get(uri)!
      expect(version).toBe(file.version + 1)
      file.version = version
      for (const { range, text } of params.contentChanges) {
        const lines = new Lines(file.text)
        file.text =
          file.text.slice(0, lines.offsetAt(range.start)) +
          text +
          file.text.slice(lines.offsetAt(range.end))
      }
    }
  }
  return Object.fromEntries(
    Array.from(files, ([uri, { text }]) => [decodeURIComponent(uri), text])
  )
}

/** Any question brings the server up to date. */
const settle = (opened: Opened, path?: string) =>
  complete(
    opened,
    `${opened.project.textOf(opened.project.fileAt(path ?? "main.typ")!.id)}|`,
    path
  )

test("keeps every text the same, with small changes", async () => {
  const opened = await open({
    "main.typ": "Hello 😀\n",
    "a b/é.typ": "= One\n",
    "refs.bib": "",
  })
  const { project, sent } = opened
  await settle(opened)
  const pieces = ["#", "a", "😀", "é", "\n", "\u2028", "(", '"', "𝒜b"]
  let seed = 7
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below
  for (let round = 0; round < 60; round++) {
    const { view } = project
    const file = view.files[random(view.files.length)]!
    if (file.kind !== "text") continue
    const { text } = file
    const at = random(text.length + 1)
    if (random(3) === 0) text.delete(at, random(text.length - at + 1))
    else text.insert(at, pieces[random(pieces.length)]!)
    if (round % 3 === 0) await settle(opened)
  }
  await settle(opened)
  const has = filesAfter(sent)
  delete has["untitled:p/:main.typ"]
  expect(has).toEqual(
    Object.fromEntries(
      project.view.files.map(({ id, path }) => [
        `untitled:p/${path}`,
        project.textOf(id),
      ])
    )
  )
  const before = sent.length
  const main = project.fileAt("main.typ")!
  if (main.kind === "text") main.text.insert(0, "x")
  await settle(opened)
  const change = sent
    .slice(before)
    .filter(({ method }) => /Change$/.test(method))
  expect(change).toHaveLength(1)
  expect(change[0]!.params.contentChanges).toMatchObject([{ text: "x" }])
})

test("follows renames, deletions, new files and another main file", async () => {
  const opened = await open({
    "main.typ": "",
    "a.typ": "#let first = 1\n= A <in-a>",
    "other.typ": "= Other <in-other>\n",
  })
  const { project } = opened
  const labels = async (marked: string) =>
    (await complete(opened, marked)).labels
  expect(await labels('#include "a.typ"\n@|')).toEqual(["in-a"])

  project.renameFile(project.fileAt("a.typ")!.id, "b.typ")
  expect(await labels('#include "b.typ"\n@|')).toEqual(["in-a"])
  expect(await labels('#import "b.typ": |')).toContain("first")
  expect(await labels('#import "a.typ": |')).toEqual([])

  project.addFiles([{ path: "a.typ", text: "#let second = 2" }])
  expect(await labels('#import "a.typ": |')).toContain("second")

  project.deleteFile(project.fileAt("b.typ")!.id)
  expect(await labels('#import "b.typ": |')).toEqual([])

  project.setMain(project.fileAt("other.typ")!.id)
  expect(await labels("@|")).toEqual(["in-other"])
})

test("pictures only have to exist, other files come with their bytes", async () => {
  const opened = await open({
    "main.typ": "",
    "a.png": new Uint8Array([1, 2, 3]),
    "data.cbor": new Uint8Array([0xa1, 0x63, 0x6b, 0x65, 0x79, 1]),
  })
  const { project, sent } = opened
  const contentOf = (path: string) =>
    sent
      .filter(({ method }) => method === "tinymist/fsChange")
      .flatMap(({ params }) => params.inserts)
      .filter(({ uri }) => uri.endsWith(`/${path}`))
      .map(({ content }) => content)
      .at(-1)
  const labels = async (marked: string) =>
    (await complete(opened, marked)).labels

  const cat = '#figure(image("a.png"), caption: [A]) <cat>\n'
  await vi.waitFor(async () =>
    expect(await labels(`${cat}@|`)).toEqual(["cat"])
  )
  expect(contentOf("a.png")).toEqual({ type: "ok", content: "" })

  await vi.waitFor(async () =>
    expect(await labels('#let d = cbor("data.cbor")\n#d.|')).toContain("key")
  )
  expect(contentOf("data.cbor")).toEqual({ type: "ok", content: "oWNrZXkB" })

  // One that is missing at first.
  const late = '#figure(image("b.png"), caption: [B]) <late>\n'
  await labels(`${late}@|`)
  await vi.waitFor(() =>
    expect(contentOf("b.png")).toMatchObject({ type: "err" })
  )
  const file = project.fileAt("a.png")
  if (file?.kind !== "binary") throw new Error("Not a binary file")
  project.addFiles([{ path: "b.png", blob: file.blob }])
  await vi.waitFor(async () =>
    expect(await labels(`${late}@|`)).toEqual(["late"])
  )
})

/** A page that gets these files from its own origin. */
function servePackages(files: Record<string, Record<string, string>>) {
  const asked: string[] = []
  vi.stubGlobal("location", new URL("http://app.test/projects/1"))
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url)
    const files_ = files[url.replace("http://app.test/packages/", "")]
    return files_
      ? new Response(new Uint8Array(gzipSync(tar(files_))))
      : new Response("", { status: 404 })
  })
  return asked
}

const greet = {
  "greet-1.2.3.tar.gz": {
    "typst.toml":
      '[package]\nname = "greet"\nversion = "1.2.3"\nentrypoint = "src/lib.typ"\n',
    "src/lib.typ": `#import "@preview/inner:1.0.0": twice
/// Says hello.
#let greet(name) = twice[Hello #name]
`,
  },
  "inner-1.0.0.tar.gz": {
    "typst.toml":
      '[package]\nname = "inner"\nversion = "1.0.0"\nentrypoint = "lib.typ"\n',
    "lib.typ": "#let twice(it) = it + it\n",
  },
}

test("gets packages, and those that they import", async () => {
  const asked = servePackages(greet)
  const opened = await open({ "main.typ": "" }, { packagesUrl: "/packages" })
  await vi.waitFor(async () => {
    const names = await complete(opened, '#import "@preview/greet:1.2.3": |')
    expect(names.labels).toContain("greet")
  })
  const call = await complete(
    opened,
    '#import "@preview/greet:1.2.3": greet\n= A <a>\n#gree|'
  )
  expect(call.accept("greet")).toBe("#greet(${1:})")
  expect(new Set(asked)).toEqual(
    new Set([
      "http://app.test/packages/greet-1.2.3.tar.gz",
      "http://app.test/packages/inner-1.0.0.tar.gz",
    ])
  )
})

test("a package that is missing changes nothing else", async () => {
  const asked = servePackages({})
  const opened = await open({ "main.typ": "" }, { packagesUrl: "/packages" })
  const { labels } = await complete(
    opened,
    '#import "@preview/nope:1.0.0": *\n#import "@local/x:1.0.0": *\n#head|'
  )
  expect(labels[0]).toBe("heading")
  await vi.waitFor(() => expect(asked).toHaveLength(1))
})

test("answers for the text at the time of the question", async () => {
  // As if the download took a while, in which people go on typing.
  let letStart = () => {}
  const gate = new Promise<void>((resolve) => (letStart = resolve))
  const start = localServer()
  const opened = await open(
    { "main.typ": "" },
    { startServer: (host) => gate.then(() => start(host)) }
  )
  const { project, language } = opened
  const at = placeIn(project, "One\n#|")
  const answer = language.complete!(at, new AbortController().signal)
  setText(project, "main.typ", "Someone else's line\nOne\n#hea")
  letStart()
  const { items, from, to } = (await answer)!
  expect([from, to]).toEqual([2, 2])
  expect(items.length).toBeGreaterThan(200)
  // And the next one for the newest text.
  expect((await complete(opened, "= A <new>\n@|")).labels).toEqual(["new"])
})

test("nobody waits for an answer that was given up", async () => {
  const opened = await open({ "main.typ": "" })
  const { sent, language, project } = opened
  await settle(opened)
  const before = sent.length
  const stop = new AbortController()
  const at = placeIn(project, "#h|")
  const answer = language.complete!(at, stop.signal)
  stop.abort()
  expect(await answer).toBeNull()
  expect(sent.slice(before)).toEqual([])
})

/** Servers that tests can crash. */
function crashing() {
  const hosts: ServerHost[] = []
  const start = localServer()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const startServer = (host: ServerHost): Promise<BrowserServer> => {
    hosts.push(host)
    return start(host)
  }
  return { hosts, startServer, warn }
}

test("starts once more after a crash, and then gives up", async () => {
  const { hosts, startServer, warn } = crashing()
  const opened = await open({ "main.typ": "" }, { startServer })
  await settle(opened)
  setText(opened.project, "main.typ", "= New <new>\n")
  hosts[0]!.onCrash("unreachable")
  expect((await complete(opened, "= New <new>\n@|")).labels).toEqual(["new"])
  expect(hosts).toHaveLength(2)

  hosts[1]!.onCrash("unreachable")
  expect((await complete(opened, "@|")).labels).toEqual([])
  // What needs no server still works.
  expect((await complete(opened, '#set text(font: "|")')).labels).toHaveLength(
    4
  )
  expect(hosts).toHaveLength(2)
  expect(warn).toHaveBeenCalledTimes(2)
})

test("tries to load once more", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.useFakeTimers()
  const start = localServer()
  let tries = 0
  const opened = await open(
    { "main.typ": "" },
    {
      startServer: async (host) => {
        if (++tries === 1) throw new Error("offline")
        return start(host)
      },
    }
  )
  const answer = complete(opened, "#hea|")
  await vi.advanceTimersByTimeAsync(5000)
  expect((await answer).labels[0]).toBe("heading")

  const never = await open(
    { "main.typ": "" },
    { startServer: () => Promise.reject(new Error("offline")) }
  )
  const nothing = complete(never, "#hea|")
  await vi.advanceTimersByTimeAsync(5000)
  expect((await nothing).labels).toEqual([])
})

test("a server that hangs is replaced", async () => {
  const { hosts, startServer } = crashing()
  let hangs = true
  const opened = await open(
    { "main.typ": "" },
    {
      startServer: async (host) => {
        const server = await startServer(host)
        const { request } = server
        server.request = (method, params) =>
          hangs && method === "textDocument/completion"
            ? new Promise(() => {})
            : request(method, params)
        return server
      },
    }
  )
  await opened.language.explain!(
    placeIn(opened.project, "|a"),
    new AbortController().signal
  )
  vi.useFakeTimers()
  const answer = complete(opened, "#hea|").catch(() => "late")
  await vi.advanceTimersByTimeAsync(21_000)
  expect(await answer).toBe("late")
  hangs = false
  vi.useRealTimers()
  expect((await complete(opened, "#hea|")).labels[0]).toBe("heading")
  expect(hosts).toHaveLength(2)
})

test("does nothing for a file that is gone, nor after the end", async () => {
  const opened = await open({ "main.typ": "", "a.typ": "" })
  const { project, language } = opened
  await settle(opened)
  const signal = new AbortController().signal
  const at = { ...placeIn(project, "#hea|"), path: projectPath("gone.typ") }
  expect(await language.complete!(at, signal)).toBeNull()
  language.dispose()
  expect((await complete(opened, "#hea|")).labels).toEqual([])
})

test("has no answer for a project that LaTeX builds", async () => {
  const opened = await open({ "main.typ": "" })
  const latex = { language: "latex", engine: "pdflatex", texlive: "2026" }
  opened.project.setTarget(latex as never)
  expect((await complete(opened, "#hea|")).labels).toEqual([])
})
