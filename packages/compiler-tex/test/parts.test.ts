import { gzipSync } from "fflate"
import { afterEach, describe, expect, test, vi } from "vitest"

import { AwakeClock, Heart, Watch, type Beat } from "../src/heartbeat.ts"
import { isTexWorker, texWorkerPolicy } from "../src/policy.ts"
import { sha256 } from "../src/sha256.ts"
import { fetchFrom, Texlive } from "../src/texlive.ts"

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
  function bundleOf(files: [string, string][]) {
    const objects = new Map<string, Uint8Array>()
    const add = (data: Uint8Array) => {
      const hash = sha256(data)
      objects.set(hash, data)
      return hash
    }
    const pack = add(bytes(files.map(([, text]) => text).join("")))
    const list = files.map(([path, { length }]) => [path, length])
    const index = add(gzipSync(bytes(JSON.stringify([[pack, 0, list]]))))
    const manifest = { schema: 1, index }
    const version = add(bytes(JSON.stringify(manifest)))
    const open = () => new Texlive(version, (hash) => objects.get(hash)!)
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
    expect(textOf(texlive.read("/texmf-dist/tex/b.sty"))).toBe("BB")
    expect(texlive.read("/texmf-dist/tex")).toBeNull()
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

  test("is unpacked once for many small files", () => {
    const names = Array.from({ length: 50 }, (_, i) => `/texmf-dist/${i}`)
    const { objects, version, pack } = bundleOf(
      names.map((name) => [name, "x".repeat(200_000)])
    )
    const fetchObject = vi.fn((hash: string) => objects.get(hash)!)
    const texlive = new Texlive(version, fetchObject)
    for (const name of names) texlive.read(name)
    const asked = fetchObject.mock.calls.filter(([hash]) => hash === pack)
    expect(asked).toHaveLength(1)
  })

  test("has a font ready that each letter needs again", () => {
    const font = "/texmf-dist/fonts/a.otf"
    const { objects, version, pack } = bundleOf([[font, "x".repeat(200_000)]])
    const fetchObject = vi.fn((hash: string) => objects.get(hash)!)
    const texlive = new Texlive(version, fetchObject)
    // Whoever gets it may change it.
    texlive.read(font)!.fill(0)
    expect(textOf(texlive.read(font))).toBe("x".repeat(200_000))
    const asked = fetchObject.mock.calls.filter(([hash]) => hash === pack)
    expect(asked).toHaveLength(1)
  })

  test("is refused if a file was changed on the way", () => {
    const { objects, pack, open } = bundleOf([["/texmf-dist/a", "text"]])
    objects.set(pack, bytes("evil"))
    expect(() => open().read("/texmf-dist/a")).toThrow("damaged")
  })

  test("is asked for once more if the browser kept a damaged file", () => {
    const { objects, pack, version } = bundleOf([["/texmf-dist/a", "text"]])
    const asked: boolean[] = []
    const texlive = new Texlive(version, (hash, isAgain = false) => {
      if (hash !== pack) return objects.get(hash)!
      asked.push(isAgain)
      return isAgain ? objects.get(hash)! : bytes("evil")
    })
    expect(textOf(texlive.read("/texmf-dist/a"))).toBe("text")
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
    expect(asked[1]).toMatch(/^\/files\/abc\?again=[\d.]+$/)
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
    expect(asked[1]).toMatch(/^\/files\/abc\?again=[\d.]+$/)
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

test("the worker may only load from the places it is given", () => {
  expect(isTexWorker("/assets/tex-worker-Ab_9-x.js")).toBe(true)
  expect(isTexWorker("/assets/rtex-worker-Ab_9-x.js")).toBe(false)
  const policy = texWorkerPolicy(["https://files.example.org"])
  expect(policy).toContain("https://files.example.org")
  expect(policy).toContain("default-src 'none'")
})
