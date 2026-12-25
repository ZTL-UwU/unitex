import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { requests } from "../messages.ts"
import { projectKeySchema, type ProjectKey } from "../project-key.ts"
import type { TexlabQuestion } from "../texlab.ts"
import { createTexlab, findTexlab, type Texlab } from "./texlab.ts"

const [one, two] = [
  "0197f5f0-0000-7000-8000-000000000001",
  "0197f5f0-0000-7000-8000-000000000002",
].map((id) => projectKeySchema.parse(id)) as [ProjectKey, ProjectKey]

let folder: string
let texlab: Texlab | null = null
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "unitex-texlab-")))
})
afterEach(async () => {
  texlab?.close()
  texlab = null
  vi.unstubAllEnvs()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
})

/** `|` marks the caret. */
function at(marked: string, project = one): TexlabQuestion {
  const before = marked.slice(0, marked.indexOf("|")).split("\n")
  return {
    project,
    language: "latex",
    text: marked.replace("|", ""),
    line: before.length - 1,
    character: before.at(-1)!.length,
  }
}

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Windows starts no script as a program.
describe.skipIf(process.platform === "win32")("with a stand-in", () => {
  function standIn(version = "5.26.0") {
    const script = new URL("../../test/texlab-stand-in.mjs", import.meta.url)
    const program = join(folder, "stand-in")
    const code = readFileSync(fileURLToPath(script), "utf8").replace(
      "5.26.0",
      version
    )
    writeFileSync(program, `#!${process.execPath}\n${code}`, { mode: 0o755 })
    return program
  }
  function open(version?: string) {
    const program = standIn(version)
    texlab = createTexlab({ folder, find: async () => program })
    return texlab
  }
  const notes = () =>
    readFileSync(join(folder, "run/notes"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>)
  const pids = () => notes().flatMap(({ pid }) => (pid ? [Number(pid)] : []))

  test("gives the page only what its messages allow", async () => {
    const texlab = open()
    const answer = await texlab.complete(at("é𝒳 \\fr|om"))
    expect(answer).toEqual({
      isIncomplete: true,
      from: 5,
      to: 7,
      items: [
        { label: "alpha", detail: "some.sty" },
        { label: "fromtexlab", detail: "some.sty" },
        { label: "mine", detail: "user-defined" },
      ],
    })
    expect(requests.completeLatex.output.parse(answer)).toEqual(answer)
    const about = { from: 2, to: 3, text: "From <b>TexLab</b>" }
    expect(await texlab.explain(at("ab|c"))).toEqual(about)
  })

  test("tells TexLab no path and gives it no program", async () => {
    vi.stubEnv("TEXINPUTS", "/x")
    vi.stubEnv("APP_SECRET", "x")
    await open().complete(at("\\a|"))
    const [start, ...messages] = notes()
    const { cwd, files, env } = start as {
      cwd: string
      files: string[]
      env: Record<string, string>
    }
    expect([cwd, env.TMPDIR]).toEqual([join(folder, "run"), cwd])
    expect(files).toEqual([])
    expect(existsSync(env.PATH!)).toBe(false)
    expect(env).not.toHaveProperty("TEXINPUTS")
    expect(env).not.toHaveProperty("APP_SECRET")
    expect(messages.slice(0, 5).map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "workspace/didChangeConfiguration",
      "textDocument/didOpen",
      "textDocument/completion",
    ])
    expect(messages[0]!.params).toMatchObject({
      rootUri: null,
      initializationOptions: { skipDistro: true },
    })
    // Without a folder, and with none that it could go up from.
    expect(messages[3]!.params).toMatchObject({
      textDocument: { uri: "untitled:main.tex" },
    })
    expect(JSON.stringify(messages)).not.toContain(folder)
  })

  test("answers the newest question and drops those before", async () => {
    const texlab = open()
    await texlab.complete(at("|"))
    const answers = await Promise.all(
      ["a", "b", "c", "d"].map((text) => texlab.complete(at(`${text}|`)))
    )
    expect(answers.map(Boolean)).toEqual([true, false, false, true])
    const texts = notes().flatMap(({ method, params }) =>
      method === "textDocument/didOpen"
        ? [(params as { textDocument: { text: string } }).textDocument.text]
        : []
    )
    expect(texts).toEqual(["", "a", "d"])

    // Pointing at a word does not cost anyone their list.
    const [first, second, about] = await Promise.all([
      texlab.complete(at("a|")),
      texlab.complete(at("b|")),
      texlab.explain(at("|c")),
    ])
    expect([first, second, about]).not.toContain(null)
  })

  test("does not use a version that reads files", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    for (const [version, isUsed] of [
      ["5.20.0", false],
      ["5.21.0", true],
      ["6.0.0", false],
      ["none", false],
    ] as const) {
      const texlab = open(version)
      expect((await texlab.complete(at("\\a|"))) !== null).toBe(isUsed)
      texlab.close()
    }
  })

  test("does not start for a project that was closed meanwhile", async () => {
    let found = (_: string) => {}
    const program = new Promise<string>((resolve) => (found = resolve))
    texlab = createTexlab({ folder, find: () => program })
    const answer = texlab.complete(at("\\a|"))
    texlab.close()
    found(standIn())
    expect(await answer).toBeNull()
    expect(existsSync(join(folder, "run/notes"))).toBe(false)
  })

  test("ends with the project, and starts anew for another", async () => {
    const texlab = open()
    await texlab.complete(at("\\a|"))
    expect(pids()).toHaveLength(1)
    // From a project that was open before.
    texlab.close(two)
    expect(await texlab.complete(at("\\a|"))).not.toBeNull()
    expect(pids()).toHaveLength(1)

    expect(await texlab.complete(at("\\a|", two))).not.toBeNull()
    expect(pids()).toHaveLength(2)
    await expect.poll(() => pids().map(isRunning)).toEqual([false, true])
    const answer = texlab.complete(at("\\a|", two))
    texlab.close(two)
    expect(await answer).toBeNull()
    await expect.poll(() => pids().map(isRunning)).toEqual([false, false])
  })
})

test("says nothing when there is no TexLab", async () => {
  const find = vi.fn(async () => null)
  texlab = createTexlab({ folder, find })
  expect(await texlab.complete(at("\\a|"))).toBeNull()
  expect(await texlab.explain(at("\\a|"))).toBeNull()
  // Looking takes time, too.
  expect(find).toHaveBeenCalledOnce()
  texlab.close()
  await texlab.explain(at("\\a|"))
  expect(find).toHaveBeenCalledTimes(2)
})

test("takes questions only with a text and a place", () => {
  const question = at("\\a|")
  const { input } = requests.completeLatex
  expect(input.safeParse(question).success).toBe(true)
  for (const more of [
    { program: "/bin/sh" },
    { method: "workspace/executeCommand" },
    { uri: "file:///etc/passwd" },
    { project: "../x" },
    { language: "perl" },
    { text: "x".repeat(2_000_001) },
    { line: -1 },
    { character: 1.5 },
  ]) {
    expect(input.safeParse({ ...question, ...more }).success).toBe(false)
  }
})

test("starts none from a folder of a project", async () => {
  const [ours, paper, link] = ["ours", "paper", "link"].map((name) =>
    join(folder, name)
  ) as [string, string, string]
  const name = process.platform === "win32" ? "texlab.exe" : "texlab"
  mkdirSync(join(paper, "bin"), { recursive: true })
  writeFileSync(join(paper, "bin", name), "", { mode: 0o755 })
  symlinkSync(paper, link, "junction")
  for (const listed of [paper, link]) {
    vi.stubEnv("PATH", join(listed, "bin"))
    expect(await findTexlab(ours, [])).toMatchObject({ origin: "installed" })
    for (const picked of [paper, link]) {
      const found = await findTexlab(ours, [picked])
      expect(found?.program ?? "").not.toContain(folder)
    }
  }
})

/** Set `UNITEX_TEXLAB` to one that is not in `PATH`. */
const real =
  process.env.UNITEX_TEXLAB ?? (await findTexlab("/none", []))?.program ?? null

describe.skipIf(!real)("the real TexLab", () => {
  const open = () => {
    texlab = createTexlab({ folder, find: async () => real })
    return texlab
  }
  const labels = async (marked: string, language = "latex") => {
    const question = { ...at(marked), language } as TexlabQuestion
    const answer = await texlab!.complete(question)
    return answer?.items.map(({ label }) => label)
  }

  test("knows the packages of a text", async () => {
    const texlab = open()
    expect(await labels("\\usetikzlibrary{ar|}")).toContain("arrows")
    expect(await labels("\\usepackage{tikz-|}")).toContain("tikz-cd")
    expect(await labels("\\usepackage{siunitx}\n𝒳é \\astro|\n")).toContain(
      "astronomicalunit"
    )
    expect(await labels("\\astro|\n")).not.toContain("astronomicalunit")
    expect(await labels("@comm|", "bibtex")).toContain("@commentary")
    const about = await texlab.explain(at("\\usepackage{ti|kz}"))
    expect(about).toMatchObject({ from: 12, to: 16 })
    expect(about!.text).toContain("graphics")
  })
})
