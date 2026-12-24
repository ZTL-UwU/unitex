import { strToU8, unzipSync } from "fflate"
import { describe, expect, test } from "vitest"

import {
  createProject,
  exportFiles,
  exportZip,
  importFiles,
  importZip,
  storeImported,
  type ImportResult,
  type RawFile,
} from "../src/index.ts"
import { MemoryBlobStore } from "../src/memory.ts"
import { hash, idOf, latex, plainView, projectWith, Random } from "./helpers.ts"

const limits = { entries: 10, fileBytes: 100, totalBytes: 250, textBytes: 50 }
const raw = (path: string, content: string | number[]): RawFile => ({
  path,
  bytes:
    typeof content === "string" ? strToU8(content) : new Uint8Array(content),
})
function done(result: ImportResult) {
  if (!result.ok) throw new Error(result.problem)
  return result
}

describe("importing a folder", () => {
  test.each<[string, RawFile, string]>([
    ["CRLF and CR", raw("a.tex", "1\r\n2\r3\n\r\n"), "1\n2\n3\n\n"],
    ["a byte order mark", raw("a.tex", [0xef, 0xbb, 0xbf, 65]), "A"],
    ["only the first byte order mark", raw("a", "\ufeff\ufeffA"), "\ufeffA"],
    ["an unknown type", raw("LICENSE", "é"), "é"],
    ["an empty file", raw("a.tex", ""), ""],
  ])("text: %s", async (_, file, text) => {
    expect(done(await importFiles([file]))).toEqual({
      ok: true,
      files: [{ path: file.path, kind: "text", text }],
      skipped: [],
      keptAsBinary: [],
    })
  })

  test.each<[string, RawFile, string | null]>([
    ["Latin-1", raw("a.tex", [0x63, 0x61, 0x66, 0xe9, 13, 10]), "not-utf8"],
    ["UTF-16", raw("a.tex", [0xff, 0xfe, 65, 0]), "not-utf8"],
    ["half a surrogate pair", raw("a.tex", [0xed, 0xa0, 0x80]), "not-utf8"],
    ["a zero byte", raw("a.tex", [65, 0, 13]), "nul"],
    ["too long", raw("a.csv", "x\r\n".repeat(20)), "too-large"],
    ["a PDF that is valid UTF-8", raw("a.PDF", "%PDF-1.4\r\n"), null],
  ])("binary, byte for byte: %s", async (_, file, reason) => {
    const { files, keptAsBinary } = done(await importFiles([file], limits))
    expect(files).toEqual([
      { path: file.path, kind: "binary", bytes: file.bytes },
    ])
    expect(keptAsBinary).toEqual(reason ? [{ path: file.path, reason }] : [])
  })

  test("lists what it skips", async () => {
    const { files, skipped } = done(
      await importFiles(
        [
          raw("a/b.tex", "first"),
          raw("A/B.tex", "second"),
          raw("a", "file"),
          raw("a/b.tex/c", ""),
          raw("../x", ""),
          raw(".git/config", ""),
          raw("a/.DS_Store", ""),
          raw("big", "x".repeat(101)),
          raw("big", "small enough"),
        ],
        limits
      )
    )
    expect(files.map(({ path }) => path)).toEqual(["a/b.tex", "big"])
    expect(skipped).toEqual([
      { path: "A/B.tex", reason: "clash", existing: "a/b.tex" },
      { path: "a", reason: "clash", existing: "a/b.tex" },
      { path: "a/b.tex/c", reason: "clash", existing: "a/b.tex" },
      { path: "../x", reason: "path", problem: "dot-segment" },
      { path: ".git/config", reason: "path", problem: "reserved-name" },
      { path: "a/.DS_Store", reason: "system-file" },
      { path: "big", reason: "too-large" },
    ])
  })

  test("stops at a limit without asking for more", async () => {
    let given = 0
    async function* endless(content: string) {
      for (;;) yield raw(`${given++}`, content)
    }
    expect(await importFiles(endless(""), limits)).toEqual({
      ok: false,
      problem: "too-many-entries",
    })
    expect(given).toBe(11)
    given = 0
    expect(await importFiles(endless("x".repeat(90)), limits)).toEqual({
      ok: false,
      problem: "too-large",
    })
    expect(given).toBe(3)
  })
})

describe("exporting and importing again", () => {
  async function copyThrough(
    project: ReturnType<typeof projectWith>,
    blobs: MemoryBlobStore,
    way: "zip" | "folder"
  ) {
    const { files, problems } = await exportFiles(project, blobs)
    expect(problems).toEqual([])
    const result = done(
      way === "zip" ? importZip(exportZip(files)) : await importFiles(files)
    )
    expect(result.skipped).toEqual([])
    const again = createProject({
      target: latex,
      main: "main.tex",
      files: await storeImported(result.files, blobs),
    })
    if (!again.ok) throw new Error(again.problem.type)
    return again.project
  }
  const contents = (project: ReturnType<typeof projectWith>) =>
    plainView(project).files.map(({ path, content }) => ({ path, content }))

  test.each(["zip", "folder"] as const)(
    "gives the same files: %s",
    async (way) => {
      const blobs = new MemoryBlobStore()
      const store = async (content: string) => ({
        hash: await blobs.put(strToU8(content)),
        size: strToU8(content).length,
      })
      const project = projectWith(
        { path: "论文/第一章.tex", text: "é 👩‍🔬\n\n" },
        { path: "empty.tex", text: "" },
        { path: "7", text: "a name that is a number" },
        { path: "__proto__", text: "x" },
        { path: "constructor/__proto__", text: "x" },
        // Each would be decided the other way without the exported kind.
        { path: "text.pdf", text: "text" },
        { path: "zero.tex", text: "a\0b" },
        { path: "mark.tex", text: "\ufeffx" },
        { path: "a/.DS_Store", text: "x" },
        { path: "ascii.txt", blob: await store("a\r\nb") },
        { path: "empty.png", blob: await store("") },
        { path: "pic.png", blob: await store("x".repeat(100_000)) }
      )
      expect(contents(await copyThrough(project, blobs, way))).toEqual(
        contents(project)
      )
    }
  )

  test("random projects survive a zip", async () => {
    const blobs = new MemoryBlobStore()
    for (let seed = 1; seed <= 30; seed++) {
      const random = new Random(seed)
      const project = projectWith()
      for (let i = 0; i < 10; i++) {
        const path = `${random.pick(["", "a/", "b/é/"])}${random.below(30)}`
        const bytes = Uint8Array.from({ length: random.below(9000) }, () =>
          random.below(random.pick([2, 256]))
        )
        const text = Array.from({ length: random.below(50) }, () =>
          random.pick(["a", "é", "\n", "👩", "\0", "\ufeff"])
        ).join("")
        project.addFiles([
          random.chance(0.5)
            ? { path, text }
            : {
                path,
                blob: { hash: await blobs.put(bytes), size: bytes.length },
              },
        ])
      }
      expect(
        contents(await copyThrough(project, blobs, "zip")),
        `seed ${seed}`
      ).toEqual(contents(project))
    }
  })

  test("another program can read the zip", async () => {
    const { files } = await exportFiles(
      projectWith("a/é"),
      new MemoryBlobStore()
    )
    expect(unzipSync(exportZip(files))).toEqual({
      "a/é": strToU8("a/é"),
      "main.tex": strToU8("Hello"),
    })
  })

  test("reports content that is missing", async () => {
    const project = projectWith({
      path: "a.png",
      blob: { hash: hash("a"), size: 1 },
    })
    const { files, problems } = await exportFiles(
      project,
      new MemoryBlobStore()
    )
    expect(files.map(({ path }) => path)).toEqual(["main.tex"])
    expect(problems).toEqual([
      {
        file: idOf(project, "a.png"),
        path: "a.png",
        hash: hash("a"),
        problem: "missing",
      },
    ])
  })
})
