import { gzipSync, zlibSync } from "fflate"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { Frames } from "../src/frames.ts"
import { awake, AwakeClock, Heart, Watch, type Beat } from "../src/heartbeat.ts"
import { nextJob } from "../src/passes.ts"
import { Processes } from "../src/processes.ts"
import type { FsNode } from "../src/host-module.ts"
import {
  frameBytes,
  rememberedPaths,
  waitingFrameBytes,
  writtenFiles,
} from "../src/limits.ts"
import { readPdfLinks } from "../src/pdf-links.ts"
import { sha256 } from "../src/sha256.ts"
import { scratchFile } from "../src/scratch-file.ts"
import {
  memoryFile,
  Scratch,
  withOverflow,
  type ScratchFile,
} from "../src/scratch.ts"
import { Content, StorageFull, Store } from "../src/store.ts"
import { applyChanges, changesFor, type Known } from "../src/sync.ts"
import { fetchFrom, Texlive } from "../src/texlive.ts"
import { Trace } from "../src/trace.ts"

const bytes = (text: string) => new TextEncoder().encode(text)
const textOf = (data: Uint8Array | null) =>
  data && new TextDecoder().decode(data)

test("hashes as the browser does", async () => {
  for (const size of [0, 1, 55, 56, 63, 64, 65, 1000, 70_000]) {
    const data = Uint8Array.from({ length: size }, (_, i) => (i * 7) % 251)
    const real = new Uint8Array(await crypto.subtle.digest("SHA-256", data))
    const hex = Array.from(real, (byte) => byte.toString(16).padStart(2, "0"))
    expect(sha256(data), `${size} bytes`).toBe(hex.join(""))
  }
})

describe("a bundle of TeX Live", () => {
  const engine = "e".repeat(64)
  function bundleOf(files: [string, string][], of = engine) {
    const objects = new Map<string, Uint8Array>()
    const add = (data: Uint8Array) => {
      const hash = sha256(data)
      objects.set(hash, data)
      return hash
    }
    const pack = add(bytes(files.map(([, text]) => text).join("")))
    const list = files.map(([path, { length }]) => [path, length])
    const index = add(gzipSync(bytes(JSON.stringify([[pack, 0, list]]))))
    const manifest = { schema: 1, engine: of, index }
    const version = add(bytes(JSON.stringify(manifest)))
    const open = () =>
      new Texlive(version, engine, (hash) => objects.get(hash)!)
    return { objects, pack, version, open }
  }

  test("has its files by path", () => {
    const { open } = bundleOf([
      ["/texmf-dist/tex/a.sty", "AAA"],
      ["/texmf-dist/tex/b.sty", "BB"],
    ])
    const texlive = open()
    expect(texlive.list("/texmf-dist/tex")).toEqual(["a.sty", "b.sty"])
    expect(texlive.find("/texmf-dist")).toBe("folder")
    expect(texlive.find("/texmf-dist/tex/c.sty")).toBeNull()
    const file = texlive.find("/texmf-dist/tex/b.sty")
    expect(file).toEqual({ pack: 0, offset: 3, size: 2 })
    expect(textOf(texlive.unpack(0))).toBe("AAABB")
  })

  test("keeps the offsets of files mixed with nested folders", () => {
    const { open } = bundleOf([
      ["/texmf-dist/tex/a.sty", "one"],
      ["/texmf-dist/tex/latex/α.sty", "two"],
      ["/texmf-dist/tex/long-name-after-a-folder.sty", "three"],
    ])
    const files = open()
    expect(files.list("/texmf-dist/tex")).toEqual([
      "a.sty",
      "latex",
      "long-name-after-a-folder.sty",
    ])
    expect(files.find("/texmf-dist/tex/long-name-after-a-folder.sty")).toEqual({
      pack: 0,
      offset: 6,
      size: 5,
    })
    expect(files.search("α.sty", "/texmf-dist/tex/")).toBe(
      "/texmf-dist/tex/latex/α.sty"
    )
  })

  test("is refused if a file was changed on the way", () => {
    const { objects, pack, open } = bundleOf([["/texmf-dist/a", "text"]])
    objects.set(pack, bytes("evil"))
    expect(() => open().unpack(0)).toThrow("damaged")
  })

  test("is asked for once more if the browser kept a damaged file", () => {
    const { objects, pack, version } = bundleOf([["/texmf-dist/a", "text"]])
    const asked: boolean[] = []
    const texlive = new Texlive(version, engine, (hash, isAgain = false) => {
      if (hash !== pack) return objects.get(hash)!
      asked.push(isAgain)
      return isAgain ? objects.get(hash)! : bytes("evil")
    })
    expect(textOf(texlive.unpack(0))).toBe("text")
    expect(asked).toEqual([false, true])
  })

  test("is then loaded past the cache, which gets the good file", () => {
    const asked: string[] = []
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        status = 200
        response = bytes("good").buffer
        open = (_: string, url: string) => void asked.push(url)
        send() {}
      }
    )
    const load = vi.fn<typeof fetch>().mockResolvedValue(new Response())
    vi.stubGlobal("fetch", load)
    try {
      const fetchObject = fetchFrom("/files/")
      expect(textOf(fetchObject("abc"))).toBe("good")
      expect(load).not.toHaveBeenCalled()
      expect(textOf(fetchObject("abc", true))).toBe("good")
    } finally {
      vi.unstubAllGlobals()
    }
    expect(asked[0]).toBe("/files/abc")
    expect(asked[1]).toMatch(/^\/files\/abc\?again=\d+$/)
    expect(load).toHaveBeenCalledWith("/files/abc", { cache: "reload" })
  })

  test("is asked for past the cache if its old address fails", () => {
    const asked: string[] = []
    vi.stubGlobal(
      "XMLHttpRequest",
      class {
        status = 200
        response = bytes("good").buffer
        open = (_: string, url: string) => void asked.push(url)
        send() {
          if (asked.length === 1) throw new Error("Blocked")
        }
      }
    )
    try {
      expect(textOf(fetchFrom("/files/")("abc"))).toBe("good")
    } finally {
      vi.unstubAllGlobals()
    }
    expect(asked[0]).toBe("/files/abc")
    expect(asked[1]).toMatch(/^\/files\/abc\?again=\d+$/)
  })

  test("is refused if it is for another engine", () => {
    const { open } = bundleOf([["/texmf-dist/a", "text"]], "f".repeat(64))
    expect(open).toThrow("another engine")
  })

  test.each([
    "/w/project/main.tex",
    "/texmf-dist/../w/project/main.tex",
    "/var/lib/texmf/./a",
    "texmf-dist/a",
    "/texmf-dist/a\nb",
  ])("cannot put a file at %j", (path) => {
    expect(bundleOf([[path, "text"]]).open).toThrow("wrong place")
  })
})

describe("the files of both workers", () => {
  const makeStore = () => new Store(new Scratch(memoryFile(), 2 ** 20).spill)

  test("are the same after an exchange, which only has what changed", () => {
    const [here, there] = [makeStore(), makeStore()]
    const [known, theirs]: [Known, Known] = [new Map(), new Map()]
    const exchange = () => {
      const changes = changesFor(known, here)
      applyChanges(theirs, there, changes)
      return changes.files.map(({ path }) => path)
    }
    here.put("/w/a", bytes("one"))
    here.put("/w/b", bytes("two"))
    here.put("/home/user/c", bytes("private to this worker"))
    expect(exchange()).toEqual(["/w/a", "/w/b"])
    here.put("/w/b", bytes("three"))
    here.removePath("/w/a")
    expect(exchange()).toEqual(["/w/b"])
    expect(there.read("/w/a")).toBeNull()
    expect(textOf(there.read("/w/b"))).toBe("three")
    expect(exchange()).toEqual([])
    // Nothing goes back that came from here.
    expect(changesFor(theirs, there).files).toEqual([])
  })

  test("leave the largest behind if they are too much", () => {
    const store = makeStore()
    store.put("/w/small", new Uint8Array(10))
    store.put("/w/large", new Uint8Array(1000))
    const { files, cut } = changesFor(new Map(), store, 100)
    expect(files.map(({ path }) => path)).toEqual(["/w/small"])
    expect(cut).toEqual(["/w/large"])
  })

  test("have a limit", () => {
    const store = new Store(new Scratch(memoryFile(), 100).spill, null, 0)
    expect(() => {
      for (let i = 0; i < 100; i++) store.put(`/w/${i}`, new Uint8Array(99))
    }).toThrow("No space left")
  })
})

test("a file goes on in memory when the browser has no more room", () => {
  const [file, room] = [memoryFile(), { end: 8192 }]
  const both = withOverflow({
    read: file.read,
    write(at, from) {
      if (at + from.length > room.end) throw new StorageFull("No room")
      file.write(at, from)
    },
  })
  const data = (size: number, value: number) => new Uint8Array(size).fill(value)
  const read = (at: number, size: number) => {
    const to = new Uint8Array(size)
    both.read(at, to)
    return to
  }
  both.write(0, data(8000, 1))
  // A snapshot can be left out, but not what a document has written.
  expect(() => both.write(8192, data(9000, 2))).toThrow(StorageFull)
  both.write(8192, data(9000, 2), true)
  expect(read(8192, 9000)).toEqual(data(9000, 2))
  expect(read(7999, 200)).toEqual(
    Uint8Array.from([1, ...data(192, 0), ...data(7, 2)])
  )
  expect(read(12_000, 1000)).toEqual(data(1000, 2))
  room.end = 20_000
  both.write(8192, data(4096, 3))
  expect(read(12_287, 2)).toEqual(Uint8Array.from([3, 2]))
})

describe("a browser with little space", () => {
  const handle = (size: number) => {
    const file = memoryFile()
    return {
      read: (to: Uint8Array, { at }: { at: number }) => (
        file.read(at, to),
        to.length
      ),
      write(from: Uint8Array, { at }: { at: number }) {
        if (at + from.length > size) throw full()
        file.write(at, from)
        return from.length
      },
    }
  }
  const full = () => new DOMException("No space", "QuotaExceededError")
  const check = (file: ScratchFile) => {
    const data = new Uint8Array(20_000).map((_, i) => i % 251)
    file.write(0, data, true)
    file.write(20_480, data, true)
    for (const at of [0, 20_480]) {
      const to = new Uint8Array(20_000)
      file.read(at, to)
      expect(to).toEqual(data)
    }
  }

  test("that cannot open a file works in memory", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue()
    const file = await scratchFile("a", 1e6, () => Promise.reject(full()))
    check(file)
    // So that nobody puts as much there as on a disk.
    expect(file.isMemory).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  test("goes on in memory, also when it had more at first", async () => {
    const open = () => Promise.resolve(handle(24_000))
    const file = await scratchFile("a", 1e6, open)
    check(file)
    expect(file.isMemory).toBeUndefined()
  })

  test("keeps some of it for the projects", async () => {
    const file = handle(1e6)
    const write = vi.spyOn(file, "write")
    check(await scratchFile("a", 30_000, () => Promise.resolve(file)))
    expect(write).toHaveBeenCalledOnce()
  })
})

describe("signs of life", () => {
  afterEach(() => vi.useRealTimers())

  test("tell a worker that is stuck from one that waits", () => {
    vi.useFakeTimers()
    const watch = new Watch(10)
    const heart = new Heart((beat) => watch.hear(beat))
    const isStuckAfter = (beat: Beat, seconds: number) => {
      vi.advanceTimersByTime(1000)
      heart.beat(beat)
      let isStuck = false
      for (let i = 0; i < seconds; i++) {
        vi.advanceTimersByTime(1000)
        isStuck = watch.isStuck
      }
      return isStuck
    }
    expect(isStuckAfter("works", 9)).toBe(false)
    expect(isStuckAfter("works", 12)).toBe(true)
    expect(isStuckAfter("works", 1)).toBe(false)
    expect(isStuckAfter("loads", 100)).toBe(false)
    expect(isStuckAfter("idle", 100)).toBe(false)
  })

  test("a computer that slept is no reason", () => {
    vi.useFakeTimers()
    const watch = new Watch(10)
    watch.hear("works")
    expect(watch.isStuck).toBe(false)
    vi.advanceTimersByTime(3_600_000)
    expect(watch.isStuck).toBe(false)
  })
})

test("time in which the computer slept does not count", () => {
  let time = 5000
  const clock = new AwakeClock(2000, () => time)
  const start = clock.now()
  time += 1500
  expect(clock.now() - start).toBe(1500)
  time += 3_600_000
  expect(clock.now() - start).toBe(3500)
})

describe("full runs", () => {
  const job = (id: number, isReleased: boolean, state: string, time = 0) => ({
    id,
    isReleased,
    work: { state, time },
  })
  const next = (...jobs: ReturnType<typeof job>[]) => nextJob(jobs)?.id

  test("go before those that only get ready", () => {
    expect(next(job(1, false, "new"), job(2, true, "paused"))).toBe(2)
    expect(next(job(1, false, "waits"), job(2, false, "ready"))).toBeUndefined()
    expect(next(job(1, true, "waits"))).toBe(1)
  })

  test("do not get ready for ever", () => {
    expect(next(job(1, false, "paused", 10_000))).toBe(1)
    expect(next(job(1, false, "paused", 60_000))).toBeUndefined()
    expect(next(job(1, true, "paused", 60_000))).toBe(1)
  })

  describe("of an old text are stopped", () => {
    let now = 0
    const kill = vi.fn()
    beforeEach(() => {
      kill.mockClear()
      vi.spyOn(performance, "now").mockImplementation(() => now)
    })
    afterEach(() => void vi.restoreAllMocks())

    /** Starts runs, and edits the text right after that. */
    function setUp(timeoutMs: number) {
      const nothing = () => {}
      const processes = new Processes(
        {} as never,
        { start: nothing, go: nothing, limit: nothing, left: () => 1e5, kill },
        nothing,
        timeoutMs
      )
      const memory = new WebAssembly.Memory({ initial: 1 })
      processes.use(memory)
      const start = () => {
        const spec = { program: "lualatex", args: [], cwd: "/w", env: {} }
        const data = new TextEncoder().encode(JSON.stringify(spec))
        new Uint8Array(memory.buffer).set(data)
        const id = processes.imports.host_spawn(0, data.length)
        processes.imports.host_write(id, 0, 0)
        return { id, editedAt: awake() + 1 }
      }
      /** Lets time pass, with pages so often. True if a run was stopped. */
      const pass = (
        { id, editedAt }: ReturnType<typeof start>,
        seconds: number,
        every = Infinity
      ) => {
        for (let second = 1; second <= seconds; second++) {
          // No more at once than a computer that is awake. The clock adds up
          // fractions, so whole seconds could end just before a limit.
          now += 1000.001
          if (second % every === 0) processes.turnPage(id, false)
          if (processes.stopOutdated(editedAt)) return true
        }
        return false
      }
      return { processes, start, pass }
    }

    test("if no page comes for unusually long", () => {
      const { processes, start, pass } = setUp(180_000)
      const old = start()
      expect(pass({ ...old, editedAt: -Infinity }, 30)).toBe(false)
      expect(pass(old, 1)).toBe(true)
      expect(kill).toHaveBeenCalledExactlyOnceWith(old.id)
      expect(processes.imports.host_status(old.id)).not.toBe(-1)
      // The next one gets longer, so that a slow document has its turn.
      const next = start()
      expect(pass(next, 19)).toBe(false)
      expect(pass(next, 1)).toBe(true)
    })

    test("soon if there are pages before an endless loop", () => {
      const { start, pass } = setUp(180_000)
      const old = start()
      expect(pass(old, 4, 1)).toBe(false)
      expect(pass(old, 9)).toBe(false)
      expect(pass(old, 1)).toBe(true)
    })

    test("late if pages keep coming, but not never", () => {
      const { start, pass } = setUp(180_000)
      const old = start()
      expect(pass(old, 59, 2)).toBe(false)
      expect(pass(old, 1, 2)).toBe(true)
    })

    test("only late while BibTeX and MakeIndex work after the last page", () => {
      const { processes, start, pass } = setUp(180_000)
      const old = start()
      expect(pass(old, 4, 1)).toBe(false)
      processes.turnPage(old.id, true)
      expect(pass(old, 40)).toBe(false)
      processes.finish(old.id, 0, "")
      // Their time is no reason to wait longer for a page.
      const next = start()
      expect(pass(next, 4)).toBe(false)
      expect(pass(next, 1)).toBe(true)
    })

    test("no sooner after a run that was short", () => {
      const { processes, start, pass } = setUp(180_000)
      const short = start()
      expect(pass(short, 1, 1)).toBe(false)
      processes.finish(short.id, 0, "")
      expect(pass(start(), 40, 4)).toBe(false)
    })
  })
})

describe("messages of an engine", () => {
  const frame = (length: number, data = new Uint8Array(length)) => {
    const all = new Uint8Array(4 + data.length)
    new DataView(all.buffer).setUint32(0, length, true)
    all.set(data, 4)
    return all
  }

  test("are whole, however they come", () => {
    const all = [
      ...frame(3, bytes("one")),
      ...frame(0),
      ...frame(3, bytes("two")),
    ]
    for (const size of [1, 2, 5, 100]) {
      const frames = new Frames()
      for (let i = 0; i < all.length; i += size) {
        expect(frames.write(Uint8Array.from(all.slice(i, i + size)))).toBe(true)
      }
      const found = Array.from({ length: 3 }, () => textOf(frames.shift()!))
      expect(found, `in pieces of ${size}`).toEqual(["one", "", "two"])
      expect(frames.shift()).toBeUndefined()
    }
  })

  test("have a limit for one", () => {
    expect(new Frames().write(frame(frameBytes, new Uint8Array(0)))).toBe(true)
    expect(new Frames().write(frame(frameBytes + 1, new Uint8Array(0)))).toBe(
      false
    )
    expect(new Frames().write(frame(2 ** 32 - 1, new Uint8Array(0)))).toBe(
      false
    )
  })

  test("have a limit for all that wait, also for empty ones", () => {
    const frames = new Frames()
    const large = frame(2 ** 20)
    let count = 0
    while (count < 1000 && frames.write(large)) count++
    expect(count).toBeLessThan(waitingFrameBytes / 2 ** 20)
    expect(count).toBeGreaterThan(50)
    const empty = new Frames()
    const some = Uint8Array.from({ length: 4000 }, () => 0)
    let parts = 0
    while (parts < 10_000 && empty.write(some)) parts++
    expect(parts).toBeLessThan(1000)
    // Whoever reads them makes room.
    const read = new Frames()
    for (let i = 0; i < 200; i++) {
      expect(read.write(large)).toBe(true)
      expect(read.shift()).toHaveLength(2 ** 20)
    }
  })
})

describe("what a run has read", () => {
  const use = {
    content: new Content(null),
    size: 0,
    isScan: false,
    position: 0,
  }

  test("is remembered up to a limit", () => {
    for (const add of [
      (trace: Trace, i: number) => trace.addMissing(`/w/${i}`),
      (trace: Trace) => trace.addRead("/w/a", { ...use }),
    ]) {
      const trace = new Trace()
      for (let i = 0; i < rememberedPaths - 1; i++) add(trace, i)
      expect(trace.isFull).toBe(false)
      expect(Trace.of(trace).isFull).toBe(false)
      for (let i = 0; i < 10; i++) add(trace, rememberedPaths + i)
      expect(trace.isFull).toBe(true)
      expect(trace.missing.size + trace.reads.size).toBe(0)
    }
  })

  test("a path counts once, and a copy goes on counting", () => {
    const trace = new Trace()
    for (let i = 0; i < 2 * rememberedPaths; i++) trace.addMissing("/w/a")
    expect(trace.isFull).toBe(false)
    for (let i = 0; i < rememberedPaths - 2; i++) trace.addMissing(`/w/${i}`)
    const copy = Trace.of(trace)
    copy.addMissing("/w/one more")
    expect(copy.isFull).toBe(true)
  })

  test("deleted files are forgotten", () => {
    const store = new Store(new Scratch(memoryFile(), 100).spill)
    const trace = new Trace()
    const write = (path: string) => {
      const stored = store.put(path, new Uint8Array(0))
      trace.addWritten(path, { stored } as Partial<FsNode> as FsNode)
    }
    write("/w/kept")
    for (let i = 0; i < 3 * writtenFiles; i++) {
      write(`/w/${i}`)
      store.removePath(`/w/${i}`)
    }
    expect(trace.written.size).toBeLessThanOrEqual(2 * writtenFiles)
    trace.forgetDeleted()
    expect([...trace.written.keys()]).toEqual(["/w/kept"])
  })
})

describe("links in a PDF", () => {
  /** A PDF with these objects, from number 1. The first is the root. */
  function pdfOf(...objects: string[]) {
    let text = "%PDF-1.7\n"
    const places = objects.map((object, i) => {
      const at = text.length
      text += `${i + 1} 0 obj\n${object}\nendobj\n`
      return `${String(at).padStart(10, "0")} 00000 n \n`
    })
    const table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}`
    return bytes(
      `${text}${table}trailer\n<< /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`
    )
  }
  const page = (annotations: string) => [
    "<< /Type /Catalog /Pages 2 0 R /Names << /Dests 4 0 R >> >>",
    "<< /Kids [3 0 R] /Count 1 /MediaBox [0 0 100 200] >>",
    `<< /Type /Page /Parent 2 0 R /Annots [${annotations}] >>`,
  ]
  const link = (action: string) =>
    `<< /Subtype /Link /Rect [10 20 30 40] ${action} >>`
  const box = { x: 10, y: 160, width: 20, height: 20 }

  test("are found with the places they lead to", () => {
    const annotations = [
      link("/A << /S /URI /URI (https://example.org/\\(a\\)) >>"),
      link("/A << /S /GoTo /D (part) >>"),
    ].join(" ")
    const names = "<< /Names [(part) [3 0 R /XYZ 5 150 null]] >>"
    const links = readPdfLinks(pdfOf(...page(annotations), names))
    expect(links?.get(0)).toEqual({
      links: [
        { box, to: { url: "https://example.org/(a)" } },
        { box, to: { destination: "part" } },
      ],
      destinations: [{ name: "part", x: 5, y: 50 }],
    })
  })

  test("a file that nobody can read has none, and ends", () => {
    const good = pdfOf(...page(link("/A << /S /GoTo /D (x) >>")), "<< >>")
    const itself = "<< /Kids [4 0 R 4 0 R 4 0 R] /Names [(x) 4 0 R] >>"
    expect(readPdfLinks(pdfOf(...page(""), itself))).not.toBeNull()
    expect(readPdfLinks(pdfOf(...page("["), "[".repeat(1000)))).toBeNull()
    expect(readPdfLinks(new Uint8Array(0))).toBeNull()
    // Each byte in turn is another one. It may find links or not.
    for (let i = 0; i < good.length; i++) {
      const damaged = good.slice()
      damaged[i] = (damaged[i]! * 31 + 17) & 255
      expect(() => readPdfLinks(damaged), `byte ${i}`).not.toThrow()
    }
  })

  /** A PDF with a packed table, whose objects 1 and up are in the object 9. */
  function packedPdf(content: string, count: number | string, first: number) {
    const parts: Uint8Array[] = [bytes("%PDF-1.7\n")]
    const length = () => parts.reduce((sum, part) => sum + part.length, 0)
    const add = (id: number, data: Uint8Array, entries: string) => {
      const at = length()
      parts.push(
        bytes(`${id} 0 obj\n<< ${entries} /Length ${data.length} >>\nstream\n`),
        data,
        bytes("\nendstream\nendobj\n")
      )
      return at
    }
    const head = `/Filter /FlateDecode /N ${count} /First ${first}`
    const pack = add(9, zlibSync(bytes(content)), head)
    const rows = Uint8Array.from([
      ...[0, 0, 0, 0],
      ...Array.from({ length: 8 }, (_, i) => [2, 0, 9, i]).flat(),
      ...[1, pack >> 8, pack & 255, 0],
    ])
    const table = add(10, rows, "/W [1 2 1] /Size 10 /Root 1 0 R")
    parts.push(bytes(`startxref\n${table}\n%%EOF\n`))
    return Uint8Array.from(parts.flatMap((part) => [...part]))
  }

  test("are found in packed objects", () => {
    const objects = [
      ...page(link("/A << /S /URI /URI (https://example.org) >>")),
      "<< >>",
    ]
    let [head, body] = ["", ""]
    for (const [i, object] of objects.entries()) {
      head += `${i + 1} ${body.length} `
      body += `${object} `
    }
    const pdf = packedPdf(head + body, objects.length, head.length)
    expect(readPdfLinks(pdf)?.get(0)?.links).toHaveLength(1)
  })

  test("a list of packed objects that never ends is refused", () => {
    expect(
      readPdfLinks(packedPdf("(((((((((((", "1000000000000", 5))
    ).toBeNull()
  })

  test("small files that become large are refused", () => {
    const bomb = (text: string) => readPdfLinks(packedPdf(text, 1, 4))
    expect(bomb(`1 0 [${"[]".repeat(3_100_000)}]`)).toBeNull()
    expect(bomb(`1 0 [${"<<>>".repeat(800_000)}]`)).toBeNull()
    expect(bomb(`1 0 ${" ".repeat(70 * 2 ** 20)}<< >>`)).toBeNull()
    expect(bomb(`1 0 [${"[]".repeat(1000)}]`)).not.toBeNull()
  })

  test("one long text that is read again and again is refused", () => {
    const size = 2 ** 20
    const texts = [`(${"a".repeat(size)})`, `%${"a".repeat(size)}\n1`]
    texts.push(`<${"61".repeat(size / 2)}>`)
    /** Every annotation is an object of its own, in the same place. */
    const read = (text: string, count: number) => {
      const refs = Array.from({ length: count }, (_, i) => `${i + 4} 0 R`)
      const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Kids [3 0 R] >>",
        `<< /MediaBox [0 0 9 9] /Annots [${refs.join(" ")}] >>`,
        text,
      ]
      let file = "%PDF-1.7\n"
      const places = objects.map((object, i) => {
        const at = file.length
        file += `${i + 1} 0 obj\n${object}\nendobj\n`
        return at
      })
      for (let i = 1; i < count; i++) places.push(places[3]!)
      const at = file.length
      const table = places.map((at) => `${at} 00000 n \n`).join("")
      file += `xref\n1 ${places.length}\n${table}trailer\n<< /Root 1 0 R >>\n`
      return readPdfLinks(bytes(`${file}startxref\n${at}\n%%EOF\n`))
    }
    for (const text of texts) {
      expect(read(text, 5)).not.toBeNull()
      expect(read(text, 100)).toBeNull()
    }
  })

  test("a tree of pages that leads back to itself ends", () => {
    const [root, , leaf] = page("")
    const tree = "<< /Kids [2 0 R 3 0 R 2 0 R 3 0 R] /MediaBox [0 0 9 9] >>"
    const start = performance.now()
    expect(readPdfLinks(pdfOf(root!, tree, leaf!, "<< >>"))).not.toBeNull()
    expect(performance.now() - start).toBeLessThan(1000)
  })

  test("long addresses are left out, and all together have a limit", () => {
    const uri = (length: number) => {
      const url = `https://example.org/${"a".repeat(length)}`
      return link(`/A << /S /URI /URI (${url}) >>`)
    }
    const linksOf = (annotations: string, ...others: string[]) =>
      readPdfLinks(pdfOf(...page(annotations), "<< >>", ...others))?.get(0)
        ?.links ?? []
    expect(linksOf(uri(9000) + uri(100))).toHaveLength(1)
    expect(linksOf(uri(100_000) + uri(100))).toHaveLength(1)
    // The same one, which each link has for itself when it goes to the page.
    const links = linksOf("5 0 R ".repeat(20_000), uri(8000))
    expect(links.length).toBeGreaterThan(1000)
    const total = links.reduce(
      (sum, { to }) => sum + ("url" in to ? to.url.length : 0),
      0
    )
    expect(total).toBeLessThanOrEqual(16 * 2 ** 20)
  })
})
