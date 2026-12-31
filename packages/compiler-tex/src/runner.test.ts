import { describe, expect, test } from "vitest"
import { startOf } from "./plan.ts"
import { createCheckpointRunner } from "./runner.ts"
import type {
  AttachOptions,
  EmscriptenFS,
  EmscriptenNode,
  EmscriptenStream,
  EngineBindings,
  HostSavedState,
  LiveEngineApi,
  LiveModule,
  SourceVersion,
} from "./types.ts"

const BLOCK = 256
const FLAG_START = 4
const FLAG_END = 8

/**
 * `noise`: bytes that each page writes, over those of the tenth page before. Each
 * line of the page `slow` writes as many, and takes ten times as long as others.
 */
function createScriptedEngine(scriptText: string, noise = 0, slow = 0) {
  const heap = new Uint8Array(noise ? 256 * 1024 : 32 * 1024)
  const sources = new Map<string, SourceVersion>()
  const bytes = new TextEncoder().encode(scriptText)
  const starts = [0]
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 10) starts.push(i + 1)
  }
  if (starts.at(-1) !== bytes.length) starts.push(bytes.length)
  const src: SourceVersion = { bytes, starts }
  sources.set("/doc/main.tex", src)

  let fakeNow = 0
  let curLine = 0
  let curPage = 0
  let attachOpts: AttachOptions = {}
  const rootNode: EmscriptenNode = {
    id: 1,
    name: "/",
    mode: 0o40755,
    parent: null as unknown as EmscriptenNode,
    contents: {},
  }
  rootNode.parent = rootNode
  const docNode: EmscriptenNode = {
    id: 2,
    name: "doc",
    mode: 0o40755,
    parent: rootNode,
    contents: {},
  }
  ;(rootNode.contents as Record<string, EmscriptenNode>).doc = docNode
  const fileNode: EmscriptenNode = {
    id: 3,
    name: "main.tex",
    mode: 0o100644,
    parent: docNode,
    contents: bytes.slice(),
    usedBytes: bytes.length,
  }
  ;(docNode.contents as Record<string, EmscriptenNode>)["main.tex"] = fileNode

  const stream: EmscriptenStream = {
    fd: 3,
    flags: 0,
    path: "/doc/main.tex",
    position: 0,
    node: fileNode,
  }

  const fs: EmscriptenFS = {
    stat: () => ({}),
    read: () => 1,
    streams: [null, null, null, stream],
    open: () => stream,
    close: () => {},
    write: () => 0,
    doTruncate: () => 0,
    unlink: () => {},
    rename: () => {},
    mkdir: () => docNode,
    mkdirTree: () => {},
    rmdir: () => {},
    chdir: () => {},
    readFile: () => (fileNode.contents as Uint8Array).slice(),
    writeFile: (_p, d) => {
      const b = typeof d === "string" ? new TextEncoder().encode(d) : d
      fileNode.contents = b.slice()
      fileNode.usedBytes = b.length
    },
    getPath: (n) => (n === fileNode ? "/doc/main.tex" : "/doc"),
    isFile: (mode) => (mode & 0o170000) === 0o100000,
    isDir: (mode) => (mode & 0o170000) === 0o040000,
    analyzePath: (p) => ({
      exists: p === "/doc/main.tex",
      path: p,
      object: fileNode,
      parentExists: true,
      parentPath: "/doc",
      parentObject: docNode,
      name: "main.tex",
    }),
  }

  const markBytes = (p: number, n: number) => {
    for (let b = p >>> 8; b <= (p + n - 1) >>> 8; b++) heap[1024 + b] = 1
  }

  const m: LiveModule = {
    HEAPU8: heap,
    FS: fs,
    ENV: {},
    stackSave: () => curLine * 16,
    stackRestore: () => {},
    markBytes,
    _sbrk: () => heap.length,
    _host_go_on: () => 0,
    _host_waits: () => 0,
    _host_move: () => 1,
    _host_arm: () => {},
    _malloc: () => 4096,
    _free: () => {},
    callMain: () => 0,
  }

  const makeNoise = (slot: number) => {
    const start = 64 * BLOCK + slot * noise
    for (let i = 0, x = curLine; i < noise; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0
      heap[start + i] = x >>> 24
    }
    if (noise) markBytes(start, noise)
  }

  const totalLines = starts.length - 1

  const api: LiveEngineApi = {
    step() {
      while (curLine < totalLines) {
        curLine++
        const isSlow = curPage + 1 === slow
        fakeNow += isSlow ? 100 : 10
        if (isSlow) makeNoise(curLine % 10)
        // Write curLine into heap memory so checkpoints capture line state
        const off = (FLAG_END + (curLine % 16)) * BLOCK
        heap[off] = curLine & 255
        markBytes(off, 4)

        const wantLineWait =
          attachOpts.onLine?.("/doc/main.tex", curLine) ?? false
        if (wantLineWait) {
          return { reason: "line", reasons: ["line"] }
        }
        // Slow page tick check every line (every 30 ms >= 25 ms triggers tick!)
        if (m.tick?.() === 1) {
          return { reason: "tick", reasons: ["tick"] }
        }
        // Ship a page every 5 lines
        if (curLine % 5 === 0) {
          curPage++
          makeNoise(curPage % 10)
          attachOpts.onPage?.({
            number: curPage,
            bytes: new Uint8Array([curPage]),
            missing: [],
            callbacks: [],
            links: [],
            destinations: [],
            unsupported: [],
            writes: [],
          })
          return { reason: "page", reasons: ["page"] }
        }
      }
      return { reason: "end", reasons: ["end"], status: 0, writes: [] }
    },
    save(): HostSavedState {
      return {
        stack: curLine,
        streams: [
          null,
          null,
          null,
          {
            s: stream,
            fd: 3,
            flags: 0,
            path: "/doc/main.tex",
            file: sources.get("/doc/main.tex")!,
            line: curLine,
          },
        ],
        files: { generation: new Map(), writes: [] },
        page: {
          missing: [],
          callbacks: [],
          links: [],
          destinations: [],
          unsupported: [],
        },
      }
    },
    restore(state) {
      curLine = state.stack
      curPage = Math.floor(curLine / 5)
    },
  }

  const bindings: EngineBindings = {
    attach(_mod, opts) {
      attachOpts = opts ?? {}
      return api
    },
    marks: (mod) => mod.HEAPU8.subarray(1024, 1024 + (mod.HEAPU8.length >>> 8)),
    source: (b) => ({ bytes: b, starts: [0, b.length] }),
    move: (_o, _n, l) => l,
  }

  return { m, api, bindings, sources, now: () => fakeNow }
}

describe("CheckpointRunner", () => {
  test("saves page and <=25ms tick checkpoints and prepares cursor before line or paragraph", () => {
    const lines =
      [
        "para 1 line 1",
        "para 1 line 2",
        "",
        "para 2 line 4",
        "para 2 line 5",
        "para 2 line 6",
        "",
        "para 3 line 8",
        "para 3 line 9",
        "para 3 line 10",
      ].join("\n") + "\n"

    const eng = createScriptedEngine(lines)
    const runner = createCheckpointRunner(eng.m, eng.bindings, eng.sources, {
      args: ["main.tex"],
      slowPageIntervalMs: 25,
      slowPageFirstTickMs: 25,
      now: eng.now,
      store: { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END },
    })

    // Run to end: should save tick checkpoints (at 30 ms intervals) and page checkpoints
    const kinds: string[] = []
    for (;;) {
      const out = runner.step()
      if (out.checkpoint?.saved && out.checkpoint.id !== undefined) {
        kinds.push(runner.info(out.checkpoint.id)!.kind)
      }
      if (out.result.reason === "end") break
    }
    expect(kinds).toContain("base")
    expect(kinds).toContain("page")
    expect(kinds).toContain("tick")

    // Prepare cursor directly before line 10 (mode: "line") -> stops after delivering line 9
    // (no existing timeline checkpoint was at line 9, so a temporary cursor checkpoint is created)
    const curLine = runner.prepareCursor({
      path: "/doc/main.tex",
      line: 10,
      mode: "line",
    })
    expect(curLine.exact).toBe(true)
    expect(curLine.deliveredLine).toBe(9)
    expect(runner.info(curLine.id)?.kind).toBe("cursor")

    // Prepare cursor before paragraph containing line 9 -> stops at blank line 7
    const curPara = runner.prepareCursor({
      path: "/doc/main.tex",
      line: 9,
      mode: "paragraph",
    })
    expect(curPara.exact).toBe(true)
    expect(curPara.deliveredLine).toBe(7)
    // Previous temporary cursor checkpoint was freed when cursor moved!
    expect(runner["store"].has(curLine.id)).toBe(false)

    runner.dispose()
  })

  test("the preamble base survives a page-only splice", () => {
    const eng = createScriptedEngine("one\ntwo\nthree\nfour\nfive\n")
    const runner = createCheckpointRunner(eng.m, eng.bindings, eng.sources, {
      args: ["main.tex"],
      savePreamble: true,
      store: { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END },
    })
    const base = runner.step().checkpoint!.id!
    const page = runner.step().checkpoint!.id!
    runner.spliceTimeline([page], [])
    expect(runner.findCheckpointBefore("/doc/main.tex", 2)).toBe(base)
    runner.restore(base)
    expect(runner.hasDelivered("/doc/main.tex", 2)).toBe(false)
    runner.dispose()
  })

  test("an input read only at a discarded wait still bounds the restart", () => {
    const eng = createScriptedEngine(
      "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n"
    )
    const original = eng.bindings.attach
    eng.bindings.attach = (m, options) =>
      original(m, {
        ...options,
        onLine(path, line) {
          if (line === 7) options?.onLine?.("/doc/chapter.tex", 1)
          return options?.onLine?.(path, line) ?? false
        },
      })
    const runner = createCheckpointRunner(eng.m, eng.bindings, eng.sources, {
      args: ["main.tex"],
      slowPageIntervalMs: 25,
      slowPageFirstTickMs: 25,
      now: eng.now,
      store: { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END },
    })
    const base = runner.step().checkpoint!.id!
    expect(runner.info(base)?.pageNumber).toBe(0)
    const first = runner.step().checkpoint!.id!
    runner.step()
    const last = runner.step().checkpoint!.id!
    runner.spliceTimeline([first, last], [])
    expect(runner.findCheckpointBefore("/doc/chapter.tex", 1)).toBe(first)
    expect(runner.findCheckpointBefore("/doc/main.tex", 1)).toBeNull()
    runner.dispose()
  })
})

test("a run that has no room for checkpoints rarely tries to save one", () => {
  // Ten milliseconds a line, so a whole run of three seconds.
  const eng = createScriptedEngine("a\n".repeat(300))
  const runner = createCheckpointRunner(eng.m, eng.bindings, eng.sources, {
    args: [],
    slowPageIntervalMs: 25,
    slowPageFirstTickMs: 25,
    now: eng.now,
    store: {
      flagStartBlock: FLAG_START,
      flagEndBlock: FLAG_END,
      budgetBytes: 1,
    },
  })
  const tries: number[] = []
  let pages = 0
  for (;;) {
    const out = runner.step()
    if (out.checkpoint) tries.push(eng.now())
    expect(out.checkpoint?.saved ?? false).toBe(false)
    pages += out.pages.length
    if (out.result.reason === "end") break
  }
  expect(pages).toBe(60)
  expect(tries.length).toBeGreaterThan(1)
  expect(tries.length).toBeLessThan(5)
  runner.dispose()
})

test("the checkpoint after the preamble costs all of the preamble", () => {
  const eng = createScriptedEngine("a\n".repeat(4))
  const attach = eng.bindings.attach
  eng.bindings.attach = (m, options) => {
    const api = attach(m, options)
    const { step } = api
    let steps = 0
    // The document asks for one with its fourth line.
    api.step = (args) =>
      ++steps === 4
        ? { ...step(args), reason: "explicit", reasons: ["explicit"] }
        : step(args)
    return api
  }
  const runner = createCheckpointRunner(eng.m, eng.bindings, eng.sources, {
    args: [],
    slowPageIntervalMs: 5,
    slowPageFirstTickMs: 5,
    now: eng.now,
    store: { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END },
  })
  const costs = Array.from({ length: 4 }, () => {
    const { checkpoint } = runner.step()
    return runner.info(checkpoint!.id!)!.costMs
  })
  // Each line takes 10 ms. Those between can go, but not the last.
  expect(costs).toEqual([10, 10, 10, 40])
  runner.dispose()
})

const main = "/doc/main.tex"
function fixture(hook?: (options: AttachOptions) => void) {
  const eng = createScriptedEngine("a\n".repeat(30))
  const attach = eng.bindings.attach
  eng.bindings.attach = (m, opts = {}) => {
    const api = attach(m, opts)
    const step = api.step
    api.step = (args) => {
      hook?.(opts)
      return step(args)
    }
    return api
  }
  eng.bindings.move = (old, next, line) =>
    line + next.starts.length - old.starts.length
  const runner = createCheckpointRunner(eng.m, eng.bindings, eng.sources, {
    args: [],
    slowPageIntervalMs: 0,
    store: { flagStartBlock: FLAG_START, flagEndBlock: FLAG_END },
  })
  const save = () => runner.step().checkpoint!.id!
  return { eng, runner, save }
}

test("a kept prefix moves with inserted lines before a later edit", () => {
  const { runner, save } = fixture()
  const first = save(),
    second = save(),
    third = save()
  const shifted = createScriptedEngine(
    "a\n".repeat(5) + "b\n".repeat(10) + "a\n".repeat(25)
  ).sources
  runner.restore(first, { sources: shifted })
  const fresh = save()
  runner.spliceTimeline([first, fresh], [third], {
    fromId: fresh,
    ontoId: second,
    restartId: fresh,
    restartOrder: 2,
    differing: [],
  })
  const changed = createScriptedEngine(
    "a\n".repeat(5) +
      "b\n".repeat(10) +
      "a\n".repeat(7) +
      "c\n" +
      "a\n".repeat(17)
  ).sources
  expect(runner.findCheckpointBefore(main, 23, changed)).toBe(fresh)
  expect(runner.findCheckpointBefore(main, 26, shifted)).toBe(third)
})
test("a second stream does not lower the first read's high water mark", () => {
  const { runner, save } = fixture((opts) => opts.onLine?.(main, 20))
  const id = save()
  runner.restore(id)
  expect(runner.hasDelivered(main, 20)).toBe(true)
})
test("a second changed file invalidates the consumed prefix", () => {
  const { runner, eng, save } = fixture((opts) =>
    opts.onLine?.("/doc/a.tex", 1)
  )
  eng.sources.set("/doc/a.tex", eng.sources.get(main)!)
  save()
  const next = new Map(eng.sources)
  next.set(
    "/doc/a.tex",
    createScriptedEngine("b\n" + "a\n".repeat(29)).sources.get(main)!
  )
  expect(runner.findCheckpointBefore(main, 20, next)).toBeNull()
})
test("lookups and unregistered reads block a later restart", () => {
  const { runner, save } = fixture((opts) =>
    opts.onPage?.({
      number: 1,
      reads: ["/doc/new.sty", "/doc/a.bib"],
      missing: [],
      links: [],
      callbacks: [],
      destinations: [],
      unsupported: [],
      writes: [],
    })
  )
  save()
  for (const path of ["/doc/new.sty", "/doc/a.bib"])
    expect(runner.findCheckpointBefore(path, 1)).toBeNull()
})
test("a byte read of a line source requires complete content equality", () => {
  const { runner, eng, save } = fixture()
  eng.m.FS.read?.(eng.m.FS.streams[3]!, new Uint8Array(1), 0, 1)
  save()
  const next = createScriptedEngine("a\n".repeat(20) + "z\n").sources
  expect(runner.findCheckpointBefore(main, 21, next)).toBeNull()
})
test.each(["end", "page"])("stale %s observations cannot escape", (reason) => {
  const { runner, eng, save } = fixture((opts) =>
    opts.onRecord?.({
      risks: 0,
      streams: [],
      rows: [{ key: "bar", flags: 1, lo: 0, hi: 0 }],
    })
  )
  const base = save(),
    old = save()
  runner.spliceTimeline([base], [old], {
    fromId: base,
    ontoId: old,
    restartId: base,
    restartOrder: 1,
    differing: [
      { key: "foo", flags: 6, before: 1n, after: 2n, until: Infinity },
      { key: "bar", flags: 6, before: 1n, after: 2n, until: Infinity },
    ],
  })
  runner.restore(old)
  if (reason === "end")
    eng.api.step = () => ({
      reason: "end",
      reasons: ["end"],
      tail: {
        close: { keys: ["bar"], risks: 0 },
        missing: [],
        links: [],
        callbacks: [],
        destinations: [],
        unsupported: [],
      },
    })
  const out = runner.step()
  expect(out.result.reason).toBe("stale")
  expect(out.pages).toHaveLength(0)
})

test("a metadata read after TeX opens a file consumes the entire version", () => {
  const { runner, save, eng } = fixture()
  eng.m.FS.stat?.(main)
  const first = save()
  eng.m.FS.stat?.(main)
  save()
  const next = createScriptedEngine("a\n".repeat(20) + "z\n").sources
  expect(runner.findCheckpointBefore(main, 21, next)).toBe(first)
})

test("a changed byte file or a formerly absent input invalidates the prefix", () => {
  const path = "/doc/data.sty"
  const { runner, save, eng } = fixture((opts) =>
    opts.onPage?.({
      number: 1,
      reads: [path, "/doc/new.bib"],
      missing: [],
      links: [],
      callbacks: [],
      destinations: [],
      unsupported: [],
      writes: [],
    })
  )
  const bytes = (v: number) => ({
    byteInput: true,
    bytes: new Uint8Array([v]),
    starts: [],
  })
  eng.sources.set(path, bytes(1))
  const first = save()
  const next = new Map(eng.sources)
  next.set(path, bytes(1))
  expect(runner.findCheckpointBefore(main, 20, next)).toBe(first)
  next.set(path, bytes(2))
  expect(runner.findCheckpointBefore(main, 20, next)).toBeNull()
  next.delete(path)
  expect(runner.findCheckpointBefore(main, 20, next)).toBeNull()
  next.set(path, bytes(1))
  next.set("/doc/new.bib", bytes(3))
  expect(runner.findCheckpointBefore(main, 20, next)).toBeNull()
})

test("a kept page remembers new prefix probes and refuses new reads of stale files", () => {
  let reads: string[] = []
  const { runner, save, eng } = fixture((opts) =>
    opts.onPage?.({
      number: 1,
      reads,
      missing: [],
      links: [],
      callbacks: [],
      destinations: [],
      unsupported: [],
      writes: [],
    })
  )
  const base = save(),
    old = save(),
    kept = save()
  runner.restore(base)
  reads = ["/doc/late.bib"]
  const fresh = save()
  runner.spliceTimeline([base, fresh], [kept], {
    fromId: fresh,
    ontoId: old,
    restartId: fresh,
    restartOrder: 2,
    differing: [],
    changedOutputs: ["/doc/late.aux"],
  })
  const next = new Map(eng.sources)
  next.set("/doc/late.bib", {
    byteInput: true,
    bytes: new Uint8Array(1),
    starts: [],
  })
  expect(runner.findCheckpointBefore(main, 30, next)).toBe(base)
  runner.restore(kept)
  reads = ["/doc/late.aux"]
  expect(runner.step().stale?.file).toBe("/doc/late.aux")
  expect(() => runner.step()).toThrow(/Restore/)
})

describe("with little room for checkpoints", () => {
  /** A document of 60 pages with 5 lines each. Far pages have nothing in common. */
  function openLarge(states: number, slow = 0) {
    const lines = Array.from({ length: 300 }, (_, i) => (i % 5 ? "text" : ""))
    const open = (budgetBytes: number) => {
      const eng = createScriptedEngine(lines.join("\n") + "\n", 16 * 1024, slow)
      const store = {
        flagStartBlock: FLAG_START,
        flagEndBlock: FLAG_END,
        budgetBytes,
      }
      const slowPageIntervalMs = slow ? 25 : 0
      const options = { args: [], slowPageIntervalMs, now: eng.now, store }
      return createCheckpointRunner(eng.m, eng.bindings, eng.sources, options)
    }
    const { scratchBytes } = open(1e9).stats()
    const runner = open(scratchBytes + states * 160 * 1024)
    const finish = () => {
      while (runner.step().result.reason !== "end");
    }
    /** Types on a page, and says after which page the run began. */
    const edit = (page: number) => {
      lines[page * 5 - 3] += "x"
      const bytes = new TextEncoder().encode(lines.join("\n") + "\n")
      const starts = [0]
      for (const line of lines) starts.push(starts.at(-1)! + line.length + 1)
      const sources = new Map([["/doc/main.tex", { bytes, starts }]])
      const id = startOf(runner, sources)!
      runner.restore(id, { sources })
      runner.cutTimeline(id)
      runner.setPlace(page)
      runner.watchParagraph("/doc/main.tex", page * 5 - 2)
      const start = runner.info(id)!.pageNumber
      finish()
      return start
    }
    finish()
    return { runner, edit }
  }

  test("each further edit at a place starts just before it", () => {
    const { runner, edit } = openLarge(2.5)
    for (const page of [40, 12, 50]) {
      edit(page)
      for (let i = 0; i < 5; i++)
        expect(page - edit(page)).toBeLessThanOrEqual(2)
      // On the page before, and there again.
      edit(page - 1)
      expect(page - edit(page)).toBeLessThanOrEqual(2)
    }
    const { totalBytes, budgetBytes, thinnedCount } = runner.stats()
    expect(totalBytes).toBeLessThanOrEqual(budgetBytes)
    expect(thinnedCount).toBeGreaterThan(0)
    runner.dispose()
  })

  test("an edit at the place before the last one starts just before it", () => {
    const { runner, edit } = openLarge(3.5)
    edit(12)
    edit(40)
    expect(40 - edit(40)).toBeLessThanOrEqual(2)
    expect(12 - edit(12)).toBeLessThanOrEqual(2)
    runner.dispose()
  })

  test("a slow page after the cursor takes no room of the pages before it", () => {
    const { runner, edit } = openLarge(2.5, 41)
    edit(40)
    for (const page of [40, 39, 40, 39])
      expect(page - edit(page)).toBeLessThanOrEqual(2)
    runner.dispose()
  })
})
