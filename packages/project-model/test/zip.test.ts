import { deflateSync, strToU8, zipSync } from "fflate"
import { describe, expect, test } from "vitest"

import { importZip, type ImportResult } from "../src/index.ts"
import { Random } from "./helpers.ts"

interface Entry {
  name: string | Uint8Array
  /** What is in the archive, by default `content` deflated. */
  data?: Uint8Array
  content?: Uint8Array
  method?: number
  flags?: number
  mode?: number
  size?: number
  crc?: number
  /** Uses the data of this earlier entry instead of adding its own. */
  sameDataAs?: number
}

/** Writes any archive, also one that no sane program would. */
function buildZip(entries: Entry[], { claimed = entries.length } = {}) {
  const parts: number[][] = []
  const directory: number[][] = []
  const offsets: number[] = []
  const u16 = (n: number) => [n & 255, (n >>> 8) & 255]
  const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)]
  const length = (list: number[][]) => list.reduce((n, p) => n + p.length, 0)

  for (const entry of entries) {
    const name =
      typeof entry.name === "string" ? strToU8(entry.name) : entry.name
    const content = entry.content ?? strToU8("content")
    const method = entry.method ?? 8
    const data = entry.data ?? (method === 0 ? content : deflateSync(content))
    // The same bytes, whose checksum fflate already knows how to compute.
    const crc = entry.crc ?? checksum(content)
    const common = [
      ...u16(20),
      ...u16(entry.flags ?? 0),
      ...u16(method),
      ...u32(0),
      ...u32(crc),
      ...u32(data.length),
      ...u32(entry.size ?? content.length),
      ...u16(name.length),
      ...u16(0),
    ]
    if (entry.sameDataAs === undefined) {
      offsets.push(length(parts))
      parts.push([...u32(0x04034b50), ...common, ...name, ...data])
    } else offsets.push(offsets[entry.sameDataAs]!)
    directory.push([
      ...u32(0x02014b50),
      ...u16(0x0314),
      ...common,
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(((entry.mode ?? 0o100644) << 16) >>> 0),
      ...u32(offsets.at(-1)!),
      ...name,
    ])
  }
  const end = [
    ...u32(0x06054b50),
    ...u32(0),
    ...u16(claimed),
    ...u16(claimed),
    ...u32(length(directory)),
    ...u32(length(parts)),
    ...u16(0),
  ]
  return Uint8Array.from([...parts, ...directory, end].flat())
}

/** Taken from an archive that fflate makes of the content. */
function checksum(content: Uint8Array): number {
  const zip = zipSync({ x: [content, { level: 0 }] })
  return new DataView(zip.buffer, zip.byteOffset).getUint32(14, true)
}

function done(result: ImportResult) {
  if (!result.ok) throw new Error(result.problem)
  return result
}
const zeros = (length: number) => new Uint8Array(length)
const limits = {
  entries: 100,
  fileBytes: 1_000_000,
  totalBytes: 3_000_000,
  textBytes: 1000,
}

test("reads what common programs write", () => {
  const zip = zipSync({
    "main.tex": strToU8("a\r\nb"),
    "folder/": zeros(0),
    "folder/é.png": [strToU8("stored"), { level: 0 }],
    "__MACOSX/._main.tex": strToU8("junk"),
  })
  expect(done(importZip(zip))).toEqual({
    ok: true,
    files: [
      { path: "main.tex", kind: "text", text: "a\nb" },
      { path: "folder/é.png", kind: "binary", bytes: strToU8("stored") },
    ],
    skipped: [{ path: "__MACOSX/._main.tex", reason: "system-file" }],
    keptAsBinary: [],
  })
  // Also from the middle of a larger buffer, and with a comment at the end.
  const inside = new Uint8Array(zip.length + 20)
  inside.set(zip, 10)
  expect(
    done(importZip(inside.subarray(10, 10 + zip.length))).files
  ).toHaveLength(2)
  const commented = new Uint8Array(zip.length + 5)
  commented.set(zip)
  commented[zip.length - 2] = 5
  expect(done(importZip(commented)).files).toHaveLength(2)
})

test("refuses unsafe entries and keeps the rest", () => {
  const { files, skipped } = done(
    importZip(
      buildZip([
        { name: "ok.tex" },
        { name: "../../escape.tex" },
        { name: "..\\..\\escape.tex" },
        { name: "/etc/passwd" },
        { name: "C:\\Windows\\x" },
        { name: ".git/hooks/pre-commit" },
        { name: ".g\u200cit/hooks/pre-commit" },
        { name: "a\0.tex" },
        { name: "OK.TEX" },
        { name: "ok.tex/below" },
        { name: "link", mode: 0o120777, content: strToU8("/etc/passwd") },
        { name: "pipe", mode: 0o010644 },
        { name: "folder", mode: 0o040755, content: zeros(0) },
        { name: "secret.tex", flags: 1 },
        { name: "lzma.tex", method: 14 },
        { name: new Uint8Array([0xd6, 0xd0]) },
        { name: "windows\\name.tex" },
      ])
    )
  )
  expect(files.map(({ path }) => path)).toEqual(["ok.tex", "windows/name.tex"])
  const path = (path: string, problem: string) => ({
    path,
    reason: "path",
    problem,
  })
  expect(skipped).toEqual([
    path("../../escape.tex", "dot-segment"),
    path("../../escape.tex", "dot-segment"),
    path("/etc/passwd", "absolute"),
    path("C:/Windows/x", "absolute"),
    path(".git/hooks/pre-commit", "reserved-name"),
    path(".g\u200cit/hooks/pre-commit", "reserved-name"),
    path("a\0.tex", "character"),
    { path: "OK.TEX", reason: "clash", existing: "ok.tex" },
    { path: "ok.tex/below", reason: "clash", existing: "ok.tex" },
    { path: "link", reason: "link" },
    { path: "pipe", reason: "link" },
    { path: "secret.tex", reason: "encrypted" },
    { path: "lzma.tex", reason: "compression" },
    { path: "\ufffd\ufffd", reason: "name-encoding" },
  ])
})

describe("bombs", () => {
  test("one file that grows a thousandfold, whatever size it claims", () => {
    const data = deflateSync(zeros(50_000_000))
    expect(data.length).toBeLessThan(100_000)
    const bomb = { name: "bomb.tex", data, content: zeros(0) }
    for (const size of [0, 10, 50_000_000]) {
      const zip = buildZip([{ ...bomb, size }, { name: "ok.tex" }])
      // Skipped, but the steps before the limit still count.
      const roomy = { ...limits, totalBytes: 10_000_000 }
      const { files, skipped } = done(importZip(zip, roomy))
      expect(files.map(({ path }) => path)).toEqual(["ok.tex"])
      expect(skipped).toEqual([{ path: "bomb.tex", reason: "too-large" }])
    }
  })

  test("many files that each fit", () => {
    const content = zeros(900_000)
    const data = deflateSync(content)
    const crc = checksum(content)
    const entries = Array.from({ length: 5 }, (_, i) => ({
      name: `${i}`,
      data,
      content: zeros(0),
      crc,
      size: content.length,
    }))
    expect(importZip(buildZip(entries), limits)).toEqual({
      ok: false,
      problem: "too-large",
    })
    expect(
      done(importZip(buildZip(entries.slice(2)), limits)).files
    ).toHaveLength(3)
  })

  test("many files that are each skipped", () => {
    const data = deflateSync(zeros(20_000_000))
    const entries = Array.from({ length: 50 }, (_, i) => ({
      name: `${i}`,
      data,
      content: zeros(0),
    }))
    expect(importZip(buildZip(entries), limits)).toMatchObject({ ok: false })
    // The same, but each breaks off with an error.
    const broken = data.slice(0, 4000)
    broken.fill(255, 3000)
    expect(
      importZip(
        buildZip(entries.map((entry) => ({ ...entry, data: broken }))),
        limits
      )
    ).toMatchObject({ ok: false, problem: "too-large" })
  })

  test("files that share their data", () => {
    // Blocks without content: nothing comes out, but all of it must be read.
    const block = [0, 0, 0, 255, 255]
    const data = Uint8Array.from({ length: 50_000 }, (_, i) => block[i % 5]!)
    data[49_995] = 1
    const entries = Array.from({ length: 50 }, (_, i) => ({
      name: `${i}`,
      data,
      content: zeros(0),
      ...(i > 0 && { sameDataAs: 0 }),
    }))
    expect(importZip(buildZip(entries), limits)).toEqual({
      ok: false,
      problem: "damaged",
    })
  })

  test("too many entries, whatever number it claims", () => {
    const entries = Array.from({ length: 101 }, (_, i) => ({ name: `${i}/` }))
    for (const claimed of [1, 101]) {
      expect(importZip(buildZip(entries, { claimed }), limits)).toEqual({
        ok: false,
        problem: "too-many-entries",
      })
    }
  })
})

describe("damage", () => {
  test("an entry that does not match its checksum or size", () => {
    const { files, skipped } = done(
      importZip(
        buildZip([
          { name: "crc", crc: 1 },
          { name: "size", size: 3 },
          { name: "stored", method: 0, crc: 1 },
          { name: "cut", data: deflateSync(strToU8("content")).slice(0, 4) },
          { name: "noise", data: new Uint8Array(20).fill(255) },
          { name: "ok" },
        ])
      )
    )
    expect(files.map(({ path }) => path)).toEqual(["ok"])
    expect(skipped.map(({ path, reason }) => [path, reason])).toEqual(
      ["crc", "size", "stored", "cut", "noise"].map((path) => [path, "damaged"])
    )
  })

  test("things that are no archive, or not one we read", () => {
    const zip = buildZip([{ name: "a" }])
    const problem = (bytes: Uint8Array) => {
      const result = importZip(bytes)
      return result.ok ? null : result.problem
    }
    expect(problem(zeros(0))).toBe("not-a-zip")
    expect(problem(strToU8("%PDF-1.7".repeat(100)))).toBe("not-a-zip")
    expect(problem(zip.slice(0, -1))).toBe("not-a-zip")
    expect(problem(zip.slice(10))).toBe("damaged")
    const zip64 = zip.slice()
    zip64.fill(255, zip.length - 6, zip.length - 2)
    expect(problem(zip64)).toBe("unsupported")
    expect(done(importZip(buildZip([]))).files).toEqual([])
  })

  test("random damage never throws", () => {
    const zip = buildZip([
      { name: "a.tex", content: strToU8("some text ".repeat(50)) },
      { name: "b/c.png", method: 0 },
      { name: "link", mode: 0o120777 },
    ])
    const random = new Random(1)
    for (let i = 0; i < 5000; i++) {
      const copy = zip.slice(
        0,
        random.chance(0.1) ? random.below(zip.length) : undefined
      )
      for (let n = random.below(4); n >= 0; n--) {
        copy[random.below(copy.length)] = random.pick([
          0,
          255,
          random.below(256),
        ])
      }
      importZip(copy, limits)
    }
  })
})
