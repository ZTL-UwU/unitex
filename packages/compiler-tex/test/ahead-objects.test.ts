import { projectPath, type FileContent } from "@unitex/project-model"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { article, createDriver, projectOf } from "./setup.ts"
import { loadObjects, type LoadRequest } from "../src/ahead-load.ts"
import table from "../src/ahead.json"
import { loadAhead, objectsAhead } from "../src/ahead.ts"

const of = (files: Record<string, string>, main = "main.tex") =>
  objectsAhead(
    new Map(
      Object.entries(files).map(([path, text]): [never, FileContent] => [
        projectPath(path) as never,
        { kind: "text", text },
      ])
    ),
    projectPath(main)
  )
const always = table.objects.slice(0, table.always)
const names: Record<string, string> = table.names
const objects = (name: string) =>
  names[name]!.split(" ").map((number) => table.objects[Number(number)]!)

describe("the objects that a project needs", () => {
  test("are few for a short document", () => {
    const short = "\\documentclass{article}\\begin{document}Hi.\\end{document}"
    expect(of({ "main.tex": short })).toEqual(always)
    expect(always.length).toBeLessThan(15)
  })

  test.each([
    ["\\documentclass{beamer}", "beamer.cls"],
    ["\\documentclass[11pt, a4paper]{article}", "size11.clo"],
    ["\\usepackage{ amsmath ,\n hyperref}", "hyperref.sty"],
    ["\\usepackage[colorlinks=true,\n a=b] {hyperref}", "hyperref.sty"],
    ["\\RequirePackage{tikz}", "tikz.sty"],
    ["\\usetikzlibrary{calc, arrows.meta}", "tikzlibraryarrows.meta.code.tex"],
    ["\\usetheme{metropolis}", "beamerthememetropolis.sty"],
    ["\\usefonttheme{serif}", "beamerfontthemeserif.sty"],
    ["\\usepackage[main=german]{babel}", "german.ldf"],
    ["\\section{One}", "\\section"],
    ["$x$", "$"],
  ])("%s", (source, name) => {
    const found = of({ "main.tex": source })
    expect(found).toEqual(expect.arrayContaining(objects(name)))
    expect(found.slice(0, always.length)).toEqual(always)
    expect(new Set(found).size).toBe(found.length)
  })

  test("leave out comments and unknown packages", () => {
    const source =
      "% \\usepackage{tikz}\n\\usepackage{no-such-thing,constructor}"
    expect(of({ "main.tex": source })).toEqual(always)
  })

  test("include those of the project's own files, which come first", () => {
    const files = {
      "text/main.tex":
        "\\documentclass{own}\\usepackage{tikz}\\input{setup}\\input{text/main}",
      "text/own.cls": "\\LoadClass{beamer}",
      "text/setup.tex": "\\usepackage{siunitx}",
      "tikz.sty": "Not the real one.",
    }
    const found = of(files, "text/main.tex")
    expect(found).toEqual(expect.arrayContaining(objects("beamer.cls")))
    expect(found).toEqual(expect.arrayContaining(objects("siunitx.sty")))
    const own = objectsAhead(
      new Map([
        [
          projectPath("main.tex"),
          { kind: "text", text: "\\usepackage{tikz}" } as const,
        ],
        [projectPath("tikz.sty"), { kind: "text", text: "" } as const],
      ]),
      projectPath("main.tex")
    )
    expect(own).toEqual(always)
  })

  test.each([
    "\\input[",
    "\\usepackage[",
    "\\usepackage{",
    "\\input []  ",
    "\\input\n",
    "\\%",
  ])("are found quickly in a hostile text of %j", (piece) => {
    const begun = performance.now()
    of({ "main.tex": piece.repeat(2 ** 18 / piece.length) })
    // It takes a few ms, and took seconds before.
    expect(performance.now() - begun).toBeLessThan(500)
  })

  test("are searched only so far, also in comments", () => {
    const comment = `%${"x".repeat(2 ** 17 - 1)}`
    const files = {
      "main.tex": "\\input{a}\\input{b}\\input{c}",
      "a.tex": comment,
      "b.tex": comment,
      "c.tex": "\\usepackage{tikz}",
    }
    expect(of(files)).toEqual(always)
    expect(of({ ...files, "b.tex": "" }).length).toBeGreaterThan(always.length)
  })

  test("have no babel for a language alone", () => {
    const found = of({ "main.tex": "\\documentclass[german]{article}" })
    const babel = new Set(objects("babel.sty"))
    expect(found.filter((hash) => babel.has(hash))).toEqual([])
    expect(found.length).toBeLessThan(always.length + 5)
  })

  test("work without a main file", () => {
    expect(of({}, "main.tex")).toEqual(always)
  })
})

const list = (name: string, length = 12) =>
  Array.from({ length }, (_, i) => `${name}${i}`)

describe("loading objects", () => {
  afterEach(() => void vi.restoreAllMocks())

  /** Answers wait until `answer` is called. */
  function holdAnswers() {
    const asked: string[] = []
    const signals: AbortSignal[] = []
    const waiting: (() => void)[] = []
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
      asked.push(url as string)
      const signal = init!.signal!
      signals.push(signal)
      return new Promise((resolve, reject) => {
        const status = url === "/bad" ? 404 : 200
        waiting.push(() => resolve(new Response("x", { status })))
        signal.addEventListener("abort", () => reject(signal.reason as Error))
      })
    })
    return { asked, signals, answer: () => waiting.shift()!() }
  }
  const load = (hashes: string[], onLoaded: (hash: string) => void) =>
    loadObjects({ role: "ahead", url: "/", hashes }, onLoaded)

  test("a few at a time, in order", async () => {
    const { asked, answer } = holdAnswers()
    const done: string[] = []
    const work = load(list("a"), (hash) => done.push(hash))
    expect(asked).toEqual(["/a0", "/a1", "/a2", "/a3", "/a4"])
    for (let i = 0; i < 12; i++) {
      await vi.waitFor(() => expect(asked).toHaveLength(Math.min(12, i + 5)))
      answer()
    }
    await work
    expect(done).toEqual(list("a"))
  })

  test("stops at the first problem", async () => {
    const { asked, answer, signals } = holdAnswers()
    const work = load(["bad", ...list("b")], () => {})
    answer()
    await work
    expect(asked).toHaveLength(5)
    expect(signals.every(({ aborted }) => aborted)).toBe(true)
  })

  test("stops if nothing arrives", async () => {
    vi.useFakeTimers()
    try {
      const { asked, signals } = holdAnswers()
      const work = load(list("c"), () => {})
      await vi.advanceTimersByTimeAsync(4000)
      await work
      expect(asked).toHaveLength(5)
      expect(signals.every(({ aborted }) => aborted)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("waiting for them", () => {
  // Other tests write to the same storage at the same time.
  let note: string | null = null
  beforeEach(() => {
    note = null
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => note)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((_, value) => {
      note = value
    })
  })
  afterEach(() => void vi.restoreAllMocks())

  function begin(hashes: string[]) {
    const worker = {
      postMessage: vi.fn<(request: LoadRequest) => void>(),
      terminate: vi.fn<() => void>(),
      onmessage: (_: { data: string | null }) => {},
      onerror: () => {},
    }
    const newWorker = vi.fn<() => Worker>(() => worker as unknown as Worker)
    const { index, start, opened, stop } = loadAhead(newWorker, "/", hashes)
    const ended: string[] = []
    void index.then(() => ended.push("index"))
    void start.then(() => ended.push("start"))
    const say = async (data: string | null) => {
      worker.onmessage({ data })
      await Promise.resolve()
    }
    return { worker, newWorker, ended, say, opened, stop }
  }

  test("ends in two steps, and opening again loads only what is new", async () => {
    const hashes = list("a", always.length + 1)
    const { worker, ended, say } = begin(hashes)
    await say("a0")
    expect(ended).toEqual([])
    await say("a1")
    expect(ended).toEqual(["index"])
    for (const hash of hashes.slice(2, -2)) await say(hash)
    expect(ended).toEqual(["index"])
    await say(hashes.at(-2)!)
    expect(ended).toEqual(["index", "start"])
    expect(worker.terminate).not.toHaveBeenCalled()
    await say(hashes.at(-1)!)
    await say(null)
    expect(worker.terminate).toHaveBeenCalled()

    const again = begin(hashes)
    await Promise.resolve()
    expect(again.ended).toEqual(["index", "start"])
    expect(again.newWorker).not.toHaveBeenCalled()
    const more = begin([...hashes, "new"])
    more.opened()
    expect(more.worker.postMessage.mock.lastCall![0].hashes).toEqual(["new"])
    more.stop()
  })

  test("on the next visit only for the rest, until a day has passed", async () => {
    const hashes = list("b", always.length + 1)
    const first = begin(hashes)
    for (const hash of hashes.slice(0, -2)) await first.say(hash)
    expect(note).toBeNull()
    await first.say(hashes.at(-2)!)
    first.stop()
    expect(note).toMatch(new RegExp(`^${table.texliveVersion} \\d+$`))

    // Other names, because this page knows what it has loaded.
    const others = list("c", always.length + 1)
    const askedWith = async (value: string) => {
      note = value
      const next = begin(others)
      await Promise.resolve()
      const ended = [...next.ended]
      const isLater = next.newWorker.mock.calls.length === 0
      next.opened()
      expect(next.newWorker).toHaveBeenCalledOnce()
      next.stop()
      const [request] = next.worker.postMessage.mock.lastCall!
      return { isLater, ended, hashes: request.hashes }
    }
    expect(await askedWith(note!)).toEqual({
      isLater: true,
      ended: ["index", "start"],
      hashes: others.slice(-1),
    })
    const time = Number(note!.split(" ")[1])
    for (const bad of [
      `${table.texliveVersion} ${time - 25 * 3600 * 1000}`,
      `${table.texliveVersion} ${time + 3600 * 1000}`,
      `${"0".repeat(64)} ${time}`,
      table.texliveVersion,
      "",
    ]) {
      expect(await askedWith(bad), bad).toEqual({
        isLater: false,
        ended: [],
        hashes: others,
      })
    }
  })

  test("not at all if there can be no worker", async () => {
    vi.useFakeTimers()
    try {
      const { index, start } = loadAhead(
        () => {
          throw new Error("No more workers")
        },
        "/",
        list("d")
      )
      await Promise.all([index, start])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  test.each(["a problem", "a crash", "the session's end", "a slow line"])(
    "ends after %s",
    async (what) => {
      vi.useFakeTimers()
      try {
        const { worker, ended, say, stop } = begin(list(what, 20))
        if (what === "a problem") await say(null)
        else if (what === "a crash") worker.onerror()
        else if (what === "the session's end") stop()
        else await vi.advanceTimersByTimeAsync(20_000)
        await Promise.resolve()
        expect(ended).toEqual(["index", "start"])
        // A slow line gets on.
        expect(worker.terminate).toHaveBeenCalledTimes(
          what === "a slow line" ? 0 : 1
        )
      } finally {
        vi.useRealTimers()
      }
    }
  )
})

describe("a session", () => {
  const Real = globalThis.Worker
  afterEach(() => {
    globalThis.Worker = Real
    vi.restoreAllMocks()
  })

  /** Notes what the worker that loads ahead does. */
  function watchWorker() {
    const seen = {
      asked: [] as string[],
      loaded: [] as (string | null)[],
      isEnded: false,
    }
    globalThis.Worker = class extends Real {
      #isAhead = false
      override postMessage(message: unknown, moved?: unknown) {
        const { role, hashes } = message as Partial<LoadRequest>
        if (role !== "ahead") {
          return super.postMessage(message, moved as Transferable[])
        }
        this.#isAhead = true
        seen.asked = hashes!
        this.addEventListener("message", ({ data }) => {
          seen.loaded.push(data as string | null)
        })
        super.postMessage(message)
      }
      override terminate() {
        if (this.#isAhead) seen.isEnded = true
        super.terminate()
      }
    }
    return seen
  }
  test("begins once the files that everyone needs are there", async () => {
    const seen = watchWorker()
    vi.spyOn(Storage.prototype, "getItem").mockReturnValue(null)
    const session = await createDriver().open(
      projectOf({ "main.tex": article("\\emph{Hi.}") }),
      { shellEscape: false, clean: true, timeoutMs: 60_000 }
    )
    expect(seen.asked).toEqual([...always, ...objects("\\emph")])
    expect(seen.loaded).toEqual(expect.arrayContaining(always))
    await session.close()
    expect(seen.isEnded).toBe(true)
  })
})
