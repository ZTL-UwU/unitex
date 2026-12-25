import { spawn } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, test, vi } from "vitest"

import { CompilerError } from "@unitex/compiler-api"
import { projectPath } from "@unitex/project-model"

import {
  buildOnce,
  buildOptions,
  compile,
  createDriver,
  latex,
  standIn,
  temporaryFolder,
  TestFolder,
  text,
} from "./harness.ts"

const compiler = standIn("compiler.mjs")
const misbehaving = standIn("misbehaving.mjs")
const isWindows = process.platform === "win32"

afterEach(() => vi.unstubAllEnvs())

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The processes that `misbehaving.mjs` was in this session. */
function startedIn(outputFolder: string) {
  const [name] = readdirSync(outputFolder)
  const file = join(outputFolder, name!, "0", "pids")
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8").trim().split("\n").map(Number)
}

describe("the command", () => {
  test.each([
    "with space.tex",
    "100%.tex",
    "%PATH%.tex",
    "{out}.tex",
    "it's & (a) ^caret!; #1.tex",
    "chapters/-shell-escape.pdf.tex",
    "naïve 中文.tex",
  ])("gets %s as one argument", async (main) => {
    const folder = new TestFolder()
    const manifest = standIn("compiler.mjs", { language: "latex" })
    const { log, last } = await buildOnce(
      latex({ [main]: "text" }, { main }),
      manifest,
      { folder }
    )
    const isRefused = main.includes("/-")
    expect(last).toMatchObject({ type: "done", ok: !isRefused })
    if (isRefused) return expect(log).toBe("")
    const args = JSON.parse(/^arguments (.*)$/m.exec(log)![1]!) as string[]
    expect(args).toHaveLength(5)
    expect(args[4]).toBe(main)
    expect(args[3]).toBe(main.replace(/\.tex$/, ".pdf"))
  })

  test("gets neither secrets nor what changes a compiler", async () => {
    const removed = {
      APP_SECRET: "x",
      TEXINPUTS: "/x",
      TEXMFCNF: "/x",
      PERL5OPT: "-Mx",
      TYPST_ROOT: "/x",
      HTTPS_PROXY: "http://user:password@proxy",
    }
    for (const [name, value] of Object.entries(removed)) vi.stubEnv(name, value)
    const { log } = await buildOnce(latex({ "main.tex": "x" }), compiler)
    const names = /^variables (.*)$/m.exec(log)![1]!.split(" ")
    expect(names).toContain("PATH")
    for (const name of Object.keys(removed)) expect(names).not.toContain(name)
  })

  test("lets a document run commands only after approval", async () => {
    const project = latex({ "main.tex": "x" }, { engine: "lualatex" })
    const { log } = await buildOnce(project, compiler)
    expect(log).toContain('["--lua","--no-shell"')
    const build = { shellEscape: true }
    const approved = await buildOnce(project, compiler, { build })
    expect(approved.log).toContain('["--lua","--shell"')
  })

  test.skipIf(isWindows)("is never one of the project", async () => {
    const folder = new TestFolder()
    mkdirSync(folder.root, { recursive: true })
    const program = join(folder.root, "tex-stand-in")
    writeFileSync(program, "#!/bin/sh\necho 1\n", { mode: 0o755 })
    const link = join(temporaryFolder(), "bin")
    symlinkSync(folder.root, link)
    vi.stubEnv(
      "PATH",
      [folder.root, link, ".", "", process.env.PATH].join(delimiter)
    )
    for (const name of ["tex-stand-in", "./tex-stand-in", program]) {
      const manifest = standIn("compiler.mjs", {
        build: [name, "{main}", "{out}", "{engineArgs}", "{shellEscape}"],
      })
      const driver = createDriver(manifest, { folder })
      expect((await driver.probe()).missing).toEqual([
        { kind: "toolchain", name: "tex-stand-in" },
      ])
      await expect(
        driver.open(latex({ "main.tex": "x" }), buildOptions)
      ).rejects.toMatchObject({ data: { reason: "missing" } })
    }
  })
})

describe("probe", () => {
  test("finds the version, and a changed manifest differs", async () => {
    const probe = [process.execPath, "-e", 'console.log("TeX Live 2025/x")']
    const version = "TeX Live (\\d{4})"
    const info = await createDriver(
      standIn("compiler.mjs", { probe, version })
    ).probe()
    expect(info).toMatchObject({ version: "2025", missing: [] })
    expect(info.provides).toEqual([
      { language: "latex", engine: "pdflatex", texlive: "2025" },
      { language: "latex", engine: "lualatex", texlive: "2025" },
    ])
    const unknown = await createDriver(
      standIn("compiler.mjs", { probe })
    ).probe()
    expect(unknown.provides[0]).toMatchObject({ texlive: null })
    expect(unknown.fingerprint).not.toBe(info.fingerprint)
  })

  test("rejects if the program does not work", async () => {
    const probe = [process.execPath, "-e", "process.exit(3)"]
    await expect(
      createDriver(standIn("compiler.mjs", { probe })).probe()
    ).rejects.toBeInstanceOf(CompilerError)
  })
})

describe("limits", () => {
  test.each([
    ["print", "Printed too much"],
    ["write", "Wrote too much"],
  ])("a document that would %s for ever", async (mode, detail) => {
    const outputFolder = join(temporaryFolder(), "output")
    const { last } = await buildOnce(latex({ "main.tex": mode }), misbehaving, {
      outputFolder,
      limits: { printedBytes: 2 ** 20, folderBytes: 2 ** 20 },
    })
    expect(last).toMatchObject({ type: "failed", reason: "crash" })
    expect(last).toHaveProperty("detail", expect.stringContaining(detail))
    expect(startedIn(outputFolder).filter(isRunning)).toEqual([])
  })

  test("a PDF that is too large", async () => {
    const { last } = await buildOnce(
      latex({ "main.tex": "x".repeat(2000) }),
      compiler,
      { limits: { pdfBytes: 1000 } }
    )
    expect(last).toMatchObject({ type: "failed", reason: "crash" })
  })

  test("time, for the whole process tree", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    const { last } = await buildOnce(
      latex({ "main.tex": "wait 3" }),
      misbehaving,
      { outputFolder, build: { timeoutMs: 1000 } }
    )
    expect(last).toMatchObject({ type: "failed", reason: "timeout" })
    const pids = startedIn(outputFolder)
    expect(pids.length).toBeGreaterThan(1)
    expect(pids.filter(isRunning)).toEqual([])
  })

  test.skipIf(isWindows)("what a compiler leaves running", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    await buildOnce(latex({ "main.tex": "leave 2" }), misbehaving, {
      outputFolder,
    })
    const pids = startedIn(outputFolder)
    expect(pids.length).toBeGreaterThan(1)
    expect(pids.filter(isRunning)).toEqual([])
  })

  test.skipIf(isWindows)("nothing goes on after the app crashed", async () => {
    const folder = temporaryFolder()
    const outputFolder = join(temporaryFolder(), "output")
    writeFileSync(join(folder, "main.tex"), "wait 2")
    const script = fileURLToPath(
      new URL("./stand-ins/app.mjs", import.meta.url)
    )
    const setup = { manifest: misbehaving, folder, outputFolder }
    const app = spawn(process.execPath, [script, JSON.stringify(setup)], {
      stdio: "ignore",
    })
    try {
      const count = () =>
        existsSync(outputFolder) && readdirSync(outputFolder).length > 0
          ? startedIn(outputFolder).length
          : 0
      await expect.poll(count, { timeout: 10_000 }).toBe(3)
    } finally {
      app.kill("SIGKILL")
    }
    await expect
      .poll(() => startedIn(outputFolder).filter(isRunning))
      .toEqual([])
  })

  test("cancelling many builds leaves nothing", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    const session = await createDriver(misbehaving, { outputFolder }).open(
      latex({ "main.tex": "wait 1" }),
      buildOptions
    )
    const openFiles = () =>
      process.platform === "linux" ? readdirSync("/proc/self/fd").length : 0
    const before = openFiles()
    const rounds = Number(process.env.UNITEX_CANCEL_ROUNDS ?? 10)
    for (let i = 0; i < rounds; i++) {
      const { last } = await compile(session, i, ({ type }) => {
        // At every point of a build, from its start to a running child.
        if (type === "progress") {
          setTimeout(() => session.cancel(), (i * 7) % 100)
        }
      })
      expect(last.type).toBe("cancelled")
    }
    await session.close()
    // The pipe to a process closes a moment after it.
    await expect.poll(openFiles).toBeLessThanOrEqual(before)
    expect(startedIn(outputFolder).filter(isRunning)).toEqual([])
    const [name] = readdirSync(outputFolder)
    const left = readdirSync(join(outputFolder, name!, "0"))
    // Only what a next build can use.
    expect(left).not.toContain("out")
    expect(left).not.toContain("building")
  }, 60_000)
})

describe("the output folder", () => {
  const keeping = latex({ "main.tex": "\\openout kept.aux" })
  const files = (outputFolder: string) =>
    (readdirSync(outputFolder, { recursive: true }) as string[]).filter(
      (path) => path.endsWith("kept.aux")
    )

  test("is kept, unless the build is a clean one", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    const folder = new TestFolder()
    await buildOnce(keeping, compiler, { outputFolder, folder })
    const later = latex({ "main.tex": "x" })
    await buildOnce(later, compiler, { outputFolder, folder })
    expect(files(outputFolder)).toHaveLength(1)
    const build = { clean: true }
    await buildOnce(later, compiler, { outputFolder, folder, build })
    expect(files(outputFolder)).toEqual([])
  })

  test("starts empty after the app crashed during a build", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    const folder = new TestFolder()
    await buildOnce(keeping, compiler, { outputFolder, folder })
    const [name] = readdirSync(outputFolder)
    writeFileSync(join(outputFolder, name!, "0", "building"), "")
    const later = latex({ "main.tex": "x" })
    await buildOnce(later, compiler, { outputFolder, folder })
    expect(files(outputFolder)).toEqual([])
  })

  test("is removed when the toolchain has changed", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    const folder = new TestFolder()
    await buildOnce(keeping, compiler, { outputFolder, folder })
    const changed = standIn("compiler.mjs", { name: "Changed" })
    await buildOnce(latex({ "main.tex": "x" }), changed, {
      outputFolder,
      folder,
    })
    expect(files(outputFolder)).toEqual([])
    expect(readdirSync(outputFolder)).toHaveLength(1)
  })

  test("belongs to one session at a time, whose builds take turns", async () => {
    const driver = createDriver(compiler)
    const project = (word: string) => latex({ "main.tex": word })
    const sessions = await Promise.all(
      ["one", "two"].map((word) => driver.open(project(word), buildOptions))
    )
    const results = await Promise.all(sessions.map((s) => compile(s)))
    const words = results.map(({ pdf }) => new TextDecoder().decode(pdf!))
    expect(words[0]).toContain("one")
    expect(words[1]).toContain("two")
    await Promise.all(sessions.map((s) => s.close()))
  })

  test.skipIf(isWindows)("is not read or written through links", async () => {
    const outputFolder = join(temporaryFolder(), "output")
    const outside = temporaryFolder()
    writeFileSync(join(outside, "secret"), "%PDF-secret")
    const session = await createDriver(misbehaving, {
      outputFolder,
      folder: new TestFolder(),
    }).open(latex({ "main.tex": "leave" }), buildOptions)
    try {
      const [name] = readdirSync(outputFolder)
      const out = join(outputFolder, name!, "0", "out")
      mkdirSync(out)
      symlinkSync(outside, join(out, "parts"))
      session.update([
        {
          type: "write",
          path: projectPath("parts/deep/a.tex"),
          content: text(""),
        },
      ])
      const running = compile(session)
      // The build runs for a moment. Meanwhile, it could do this itself.
      await expect.poll(() => existsSync(join(out, "parts/deep"))).toBe(true)
      symlinkSync(join(outside, "secret"), join(out, "main.pdf"))
      const { pdf, last } = await running
      expect(last).toMatchObject({ type: "done", ok: false })
      expect(pdf).toBeNull()
      expect(readdirSync(outside)).toEqual(["secret"])
    } finally {
      await session.close()
    }
  })

  test("must be outside the project", async () => {
    const folder = new TestFolder()
    mkdirSync(folder.root)
    const outputFolder = join(folder.root, "output")
    await expect(
      createDriver(compiler, { folder, outputFolder }).open(
        latex({ "main.tex": "x" }),
        buildOptions
      )
    ).rejects.toMatchObject({ data: { reason: "usage" } })
  })
})

test("a preview brings what jumps between source and PDF need", async () => {
  const folder = new TestFolder()
  const session = await createDriver(compiler, { folder }).open(
    latex({ "main.tex": "x", "a.bib": "" }),
    buildOptions
  )
  const { events } = await compile(session)
  expect(events.find(({ type }) => type === "preview")).toMatchObject({
    output: { kind: "pdf", synctex: { root: folder.root } },
  })
  expect(session.previewFiles).toEqual(["main.tex", "a.bib"])
  await session.close()
})
