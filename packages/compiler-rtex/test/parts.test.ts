import { gzipSync } from "fflate"
import { afterEach, describe, expect, test, vi } from "vitest"

import { Heart, Watch, type Beat } from "../src/heartbeat.ts"
import { readPdfLinks } from "../src/pdf-links.ts"
import { sha256 } from "../src/sha256.ts"
import { memoryFile, Scratch, withOverflow } from "../src/scratch.ts"
import { StorageFull, Store } from "../src/store.ts"
import { applyChanges, changesFor, type Known } from "../src/sync.ts"
import { Texlive } from "../src/texlive.ts"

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
    return { objects, pack, open }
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

  test("is refused if a file was changed on the way", () => {
    const { objects, pack, open } = bundleOf([["/texmf-dist/a", "text"]])
    objects.set(pack, bytes("evil"))
    expect(() => open().unpack(0)).toThrow("damaged")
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
})
