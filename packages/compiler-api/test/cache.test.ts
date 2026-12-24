import {
  hashContent,
  projectPath,
  type ContentHash,
  type ProjectId,
  type ProjectSnapshot,
} from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import {
  auxiliaryKey,
  buildKey,
  calendarDate,
  createMemoryCache,
  type BuildKeyInput,
} from "../src/cache.ts"
import { latexProject, main, typstProject } from "./samples.ts"

const input: BuildKeyInput = {
  project: latexProject(),
  toolchain: ["local", "latexmk", "TeX Live 2026"],
  options: { shellEscape: false },
  date: "2026-12-24",
}

const withFiles = (files: Record<string, string>): ProjectSnapshot => ({
  requirement: latexProject().requirement,
  files: Object.entries(files).map(([path, text]) => ({
    path: projectPath(path),
    content: { kind: "text", text },
  })),
})

describe("buildKey", () => {
  test("is stable", async () => {
    // If this changes, stored builds are lost. Raise the format's number.
    expect(await buildKey(input)).toBe(
      "75c27ee72fe78917aff55db64ab45664a65c931643d1b679fd6da116ca699fd1"
    )
    const project = withFiles({ "main.tex": "a", "b.tex": "b", "ä.tex": "c" })
    const reversed = { ...project, files: [...project.files].reverse() }
    expect(await buildKey({ ...input, project: reversed })).toBe(
      await buildKey({ ...input, project })
    )
  })

  test("differs with everything that can change the result", async () => {
    const { project } = input
    const { requirement, files } = project
    const other = projectPath("other.tex")
    const bytes = new Uint8Array([1])
    const hash = await hashContent(bytes)
    const image = { kind: "binary" as const, hash, bytes }
    const variants: Partial<BuildKeyInput>[] = [
      {},
      { project: latexProject("other") },
      { project: withFiles({ "main.tex": "" }) },
      { project: { requirement, files: [] } },
      { project: { requirement: { ...requirement, main: other }, files } },
      {
        project: {
          requirement: {
            ...latexProject().requirement,
            engine: "xelatex",
          } as never,
          files,
        },
      },
      {
        project: {
          requirement: {
            ...latexProject().requirement,
            texlive: "2025",
          } as never,
          files,
        },
      },
      { project: typstProject() },
      {
        project: {
          requirement,
          files: [...files, { path: other, content: image }],
        },
      },
      { toolchain: ["local", "latexmk", "TeX Live 2025"] },
      { toolchain: ["local", "latexmk TeX Live 2026"] },
      { options: { shellEscape: true } },
      { date: "2026-12-25" },
    ]
    const keys = await Promise.all(
      variants.map((variant) => buildKey({ ...input, ...variant }))
    )
    expect(new Set(keys).size).toBe(variants.length)
  })

  test("text cannot pass for a path, a list or another file", async () => {
    const projects = [
      withFiles({ ab: "c" }),
      withFiles({ a: "bc" }),
      withFiles({ a: "b", c: "" }),
      withFiles({ a: "", b: "c" }),
      withFiles({ "a,b": "c" }),
      withFiles({ a: '","b","c' }),
      withFiles({ a: "b\0c" }),
      withFiles({ "a/b": "c" }),
    ]
    const keys = await Promise.all(
      projects.map((project) => buildKey({ ...input, project }))
    )
    expect(new Set(keys).size).toBe(projects.length)
    const [a, b] = await Promise.all([
      buildKey({ ...input, toolchain: ["a", "b"] }),
      buildKey({ ...input, toolchain: ['a","b'] }),
    ])
    expect(a).not.toBe(b)
  })
})

describe("auxiliaryKey", () => {
  const { requirement } = latexProject()
  const base = {
    project: "00000000-0000-4000-8000-000000000001" as ProjectId,
    requirement,
    toolchain: input.toolchain,
  }

  test("is one per project, engine and toolchain", async () => {
    const keys = await Promise.all([
      auxiliaryKey(base),
      auxiliaryKey({
        ...base,
        project: "00000000-0000-4000-8000-000000000002" as ProjectId,
      }),
      auxiliaryKey({ ...base, toolchain: ["server"] }),
      auxiliaryKey({
        ...base,
        requirement: {
          language: "latex",
          engine: "lualatex",
          texlive: "2026",
          main,
        },
      }),
    ])
    expect(new Set(keys).size).toBe(keys.length)
    expect(await auxiliaryKey({ ...base })).toBe(keys[0])
  })
})

describe("calendarDate", () => {
  // Late evening in Los Angeles is the next day in UTC and in Shanghai.
  const moment = new Date("2026-01-01T07:30:00Z")

  test("is the day where the engine runs, not the day in UTC", () => {
    expect(calendarDate(moment, "America/Los_Angeles")).toBe("2025-12-31")
    expect(calendarDate(moment, "UTC")).toBe("2026-01-01")
    const evening = new Date("2026-01-01T17:00:00Z")
    expect(calendarDate(evening, "Asia/Shanghai")).toBe("2026-01-02")
  })

  test("without a zone, it is the day of this computer's clock", () => {
    const local = new Date(2026, 2, 4, 0, 5)
    expect(calendarDate(local)).toBe("2026-03-04")
    expect(calendarDate(new Date(2026, 2, 4, 23, 55))).toBe("2026-03-04")
  })
})

describe("createMemoryCache", () => {
  const key = (name: string) => name as ContentHash
  const build = (byte: number) => ({
    data: new Uint8Array([byte]),
    diagnostics: [],
  })

  test("drops the build that was not used for longest", async () => {
    const cache = createMemoryCache(2)
    await cache.set(key("a"), build(1))
    await cache.set(key("b"), build(2))
    await cache.get(key("a"))
    await cache.set(key("c"), build(3))
    expect(await cache.get(key("b"))).toBeNull()
    expect((await cache.get(key("a")))?.data).toEqual(new Uint8Array([1]))
    expect((await cache.get(key("c")))?.data).toEqual(new Uint8Array([3]))
  })

  test("is not harmed by what others do to the bytes", async () => {
    const cache = createMemoryCache()
    const given = build(1)
    await cache.set(key("a"), given)
    given.data[0] = 9
    const got = await cache.get(key("a"))
    got!.data[0] = 9
    expect((await cache.get(key("a")))?.data).toEqual(new Uint8Array([1]))
  })
})
