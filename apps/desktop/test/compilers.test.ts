import { latexmkPreset } from "@unitex/compiler-node"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
} from "node:fs"
import { mkdir, rm, utimes, writeFile } from "node:fs/promises"
import { delimiter, join } from "node:path"

import type {
  CompileEvent,
  Session,
  SessionResponse,
} from "@unitex/compiler-api"
import { compilerDriverContract } from "@unitex/compiler-api/contract"
import {
  toolchainManifestSchema,
  type ToolchainManifest,
} from "@unitex/compiler-api/toolchain"
import {
  projectPath,
  type FileContent,
  type ProjectSnapshot,
} from "@unitex/project-model"
import { afterAll, describe, expect, test, vi } from "vitest"

import { projectKeySchema } from "../src/project-key.ts"
import { standIn } from "./manifest.ts"
import { requests, events } from "../src/messages.ts"
import { connectCompilers } from "../src/page/compiler-client.ts"
import { createCompilerHost } from "../src/main/compilers.ts"
import {
  installedLatexmk,
  findToolchains,
  listCompilers,
} from "../src/main/toolchains.ts"

// Not where other programs delete files all the time: TeX lists the folders
// above the project.
const cache = join(import.meta.dirname, "../../../node_modules/.cache")
mkdirSync(cache, { recursive: true })
const folder = mkdtempSync(join(cache, "unitex-host-"))
afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }))

const newId = () => projectKeySchema.parse(crypto.randomUUID())
const text = (text: string): FileContent => ({ kind: "text", text })
const latex = (files: Record<string, string>): ProjectSnapshot => ({
  requirement: {
    language: "latex",
    engine: "pdflatex",
    texlive: "2026",
    main: projectPath("main.tex"),
  },
  files: Object.entries(files).map(([path, content]) => ({
    path: projectPath(path),
    content: text(content),
  })),
})
const options = { shellEscape: false, clean: false, timeoutMs: 60_000 }

const ours = toolchainManifestSchema.parse(standIn(process.execPath))
const latexmk = toolchainManifestSchema.parse({
  id: "latexmk",
  language: "latex",
  probe: ["pdflatex", "--version"],
  version: "TeX Live (\\d{4})",
  build: [
    ...["latexmk", "-norc", "-r", "{latexmkrc}", "{engineArgs}"],
    ...["-synctex=1", "-file-line-error", "-interaction=nonstopmode"],
    ...["-outdir={out}", "{main}"],
  ],
  engineArgs: { pdflatex: ["-pdf"] },
  output: "{out}/{jobname}.pdf",
  synctex: "{out}/{jobname}.synctex.gz",
  diagnostics: "latex-log",
})
const isInstalled = process.env
  .PATH!.split(delimiter)
  .some((folder) => existsSync(join(folder, "latexmk")))

/** A page and a main process, with every message checked and copied. */
function connect(
  manifests: ToolchainManifest[] = [ours],
  mayRunPrograms = () => false,
  projectFolders: string[] = []
) {
  const host = createCompilerHost({
    manifests: Promise.resolve(manifests),
    folder,
    mayRunPrograms,
    projectFolders: () => projectFolders,
  })
  const listeners = new Set<(response: SessionResponse) => void>()
  const connection = host.connect((response) => {
    const copy = events.compilerSaid.parse(structuredClone(response))
    for (const listener of listeners) listener(copy)
  })
  const driverOf = connectCompilers({
    async callCompiler(value) {
      const copy = structuredClone(value)
      const { project, call, isPast } = requests.callCompiler.input.parse(copy)
      void connection.call(project, call, isPast)
      return undefined
    },
    onCompilerSaid(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  const { compilers } = listCompilers({ manifests, problems: [] })
  return { host, connection, driverOf, compilers }
}

const project = latex({
  "main.tex":
    "\\documentclass{article}\n\\begin{document}\nOne\n\n\\input{parts/two.tex}\n\\end{document}\n",
  "parts/two.tex": "Two\n",
})
const broken = {
  changes: [
    {
      type: "write" as const,
      path: projectPath("parts/two.tex"),
      content: text("Two\n\\undefinedcommand\n"),
    },
  ],
  at: { path: projectPath("parts/two.tex"), line: 2 },
}
for (const [manifest, isHere] of [
  [ours, true],
  [latexmk, isInstalled],
] as const) {
  describe.skipIf(!isHere)(`${manifest.id} through the messages`, () => {
    const cases = compilerDriverContract({
      createDriver: async () => {
        const { driverOf, compilers } = connect([manifest])
        return driverOf(newId(), compilers[0]!)
      },
      project,
      broken,
      ...(manifest.synctex
        ? {
            methods: ["sourceToPage", "pageToSource"],
            visible: { path: projectPath("main.tex"), line: 3 },
          }
        : { methods: [] }),
    })
    test.each(cases)("$name", ({ run }) => run(), 60_000)
  })
}

async function build(session: Session) {
  const events: CompileEvent[] = []
  for await (const event of session.compile({ revision: 0 })) events.push(event)
  return events
}
const pdfOf = (events: CompileEvent[]) => {
  const event = events.find((event) => event.type === "preview")
  return event?.type === "preview" && event.output.kind === "pdf"
    ? new TextDecoder().decode(event.output.data)
    : ""
}

test("only the person's approval lets a document run programs", async () => {
  let isAllowed = false
  const { host, driverOf, compilers } = connect([ours], () => isAllowed)
  const id = newId()
  const driver = driverOf(id, compilers[0]!)
  const document = latex({ "main.tex": "\\shell" })
  const wanted = { ...options, shellEscape: true }

  const first = await driver.open(document, wanted)
  expect(pdfOf(await build(first))).toContain("programs --no-shell")
  isAllowed = true
  const second = await driver.open(document, wanted)
  expect(pdfOf(await build(second))).toContain("programs --shell")
  // Taken back.
  isAllowed = false
  await host.stop(id)
  await expect(build(second)).rejects.toThrow()
  const third = await driver.open(document, wanted)
  expect(pdfOf(await build(third))).toContain("programs --no-shell")
  await host.stop()
})

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    // On Linux, one that was stopped has its number until its parent asks how
    // it ended. If that is the system's first process, it can take a while.
    return (
      process.platform !== "linux" ||
      !/^State:\s+[ZX]/m.test(readFileSync(`/proc/${pid}/status`, "utf8"))
    )
  } catch {
    return false
  }
}
/** Starts a build that never ends, and says which process it is. */
async function startWaiting({
  driverOf,
  compilers,
}: ReturnType<typeof connect>) {
  const id = newId()
  const driver = driverOf(id, compilers[0]!)
  const session = await driver.open(latex({ "main.tex": "\\wait" }), options)
  const events = build(session)
  const output = join(folder, id, "output")
  const pid = await vi.waitFor(() => {
    const file = readdirSync(output, { recursive: true }).find((file) =>
      String(file).endsWith(".pid")
    )
    const pid = Number(readFileSync(join(output, String(file)), "utf8"))
    // The file is there a moment before the number is in it.
    if (!pid) throw new Error("The program has not started")
    return pid
  }, 10_000)
  expect(isRunning(pid)).toBe(true)
  return { id, session, events, pid }
}

test("cancel stops the build", async () => {
  const connected = connect()
  const { session, events, pid } = await startWaiting(connected)
  session.cancel()
  expect((await events).at(-1)).toMatchObject({ type: "cancelled" })
  expect(isRunning(pid)).toBe(false)
  await connected.host.stop()
})

test("builds end with their page, also one that is just opening", async () => {
  const connected = connect()
  const { id, pid } = await startWaiting(connected)
  const driver = connected.driverOf(id, connected.compilers[0]!)
  void driver.open(latex({ "main.tex": "\\wait" }), options)
  await connected.connection.end()
  expect(isRunning(pid)).toBe(false)
  await connected.host.forget(id)
  expect(existsSync(join(folder, id))).toBe(false)
})

test("a page can only use what is in the list, and its own sessions", async () => {
  const { host, driverOf, compilers } = connect()
  const other = driverOf(newId(), { ...compilers[0]!, id: "sh" })
  await expect(other.probe()).rejects.toThrow("No such compiler")

  const sent: SessionResponse[] = []
  const connection = host.connect((response) => sent.push(response))
  const [mine, theirs] = [newId(), newId()]
  const open = { session: 1, driver: ours.id, project, options }
  await connection.call(mine, { type: "open", id: 2, ...open })
  await connection.call(theirs, {
    type: "compile",
    id: 3,
    session: 1,
    request: { revision: 0 },
  })
  expect(sent).toMatchObject([
    { type: "reply", id: 2 },
    { type: "error", id: 3, error: { reason: "usage" } },
  ])
  await host.stop()
})

test("a page cannot hide a build, or start any number", async () => {
  const connected = connect([ours], () => true)
  const { host, connection } = connected
  const { id, pid } = await startWaiting(connected)
  const open = { driver: ours.id, project, options }
  // The client counts from 1.
  for (let session = 1; session < 20; session++) {
    await connection.call(id, { type: "open", id: 100, session, ...open })
  }
  await host.stop(id)
  expect(isRunning(pid)).toBe(false)

  const sent: SessionResponse[] = []
  const other = host.connect((response) => sent.push(response))
  for (let session = 1; session < 20; session++) {
    await other.call(id, { type: "open", id: session, session, ...open })
  }
  expect(sent.filter(({ type }) => type === "reply")).toHaveLength(8)
  await other.end()
  await host.stop()
})

test("starts no program from a project's folder", async () => {
  // Windows starts no script as a program.
  if (process.platform === "win32") return
  const theirs = mkdtempSync(join(cache, "unitex-theirs-"))
  const script = `#!/bin/sh\nexec "${process.execPath}" "$@"\n`
  await writeFile(join(theirs, "theirs"), script, { mode: 0o755 })
  vi.stubEnv("PATH", `${theirs}${delimiter}${process.env.PATH}`)
  const manifest = toolchainManifestSchema.parse(standIn("theirs"))
  const probe = async (projectFolders: string[]) => {
    const { driverOf, compilers } = connect(
      [manifest],
      undefined,
      projectFolders
    )
    return (await driverOf(newId(), compilers[0]!).probe()).missing
  }
  expect(await probe([])).toEqual([])
  expect(await probe([theirs])).toHaveLength(1)
  vi.unstubAllEnvs()
  await rm(theirs, { recursive: true })
})

test("deletes what is left of projects that are gone", async () => {
  const own = join(folder, "tidy")
  const [known, gone] = [newId(), newId()]
  for (const id of [known, gone]) {
    await mkdir(join(own, id, "files"), { recursive: true })
  }
  const host = createCompilerHost({
    manifests: Promise.resolve([]),
    folder: own,
    mayRunPrograms: () => false,
    projectFolders: () => [],
  })
  // The projects cannot be read.
  await host.tidy(async () => null)
  expect(readdirSync(own)).toHaveLength(2)
  await host.tidy(async () => (name) => name === known)
  expect(readdirSync(own)).toEqual([known])
})

test("an older state has a folder of its own, which goes with it", async () => {
  const { connection, driverOf, compilers } = connect()
  const id = newId()
  const read = (...path: string[]) =>
    readFileSync(join(folder, id, ...path, "main.tex"), "utf8")
  const present = await driverOf(id, compilers[0]!).open(
    latex({ "main.tex": "Now" }),
    options
  )
  await build(present)
  const output = readdirSync(join(folder, id, "output"), { recursive: true })

  const past = driverOf(id, compilers[0]!, true)
  const old = await past.open(latex({ "main.tex": "Then" }), options)
  expect(pdfOf(await build(old))).toContain("(Then)")
  const [name] = readdirSync(join(folder, id, "past"))
  expect(read("past", name!, "files")).toBe("Then")
  expect(read("files")).toBe("Now")
  expect(readdirSync(join(folder, id, "output"), { recursive: true })).toEqual(
    output
  )
  await old.close()
  expect(readdirSync(join(folder, id, "past"))).toEqual([])

  // Also if the page goes without closing it.
  const other = await past.open(latex({ "main.tex": "Then" }), options)
  await build(other)
  expect(readdirSync(join(folder, id, "past"))).toHaveLength(1)
  await connection.end()
  expect(readdirSync(join(folder, id, "past"))).toEqual([])
  expect(read("files")).toBe("Now")
})

test.skipIf(!isInstalled)(
  "an older state gets the font index that the present one made",
  async () => {
    vi.stubEnv("TEXMFVAR", join(folder, "no-fonts"))
    vi.stubEnv("TEXMFCACHE", join(folder, "no-fonts"))
    try {
      const { host, driverOf, compilers } = connect([latexmk])
      const id = newId()
      const paper = latex({
        "main.tex":
          "\\documentclass{article}\\begin{document}Hi\\end{document}",
      })
      const present = await driverOf(id, compilers[0]!).open(paper, options)
      await build(present)
      await present.close()
      const pathsIn = (part: string, end: string) =>
        readdirSync(join(folder, id, part), {
          recursive: true,
          encoding: "utf8",
        }).filter((path) => path.endsWith(end))
      const [fonts] = pathsIn("output", "fonts")
      const names = join("luatex-cache", "generic", "names")
      const index = join(folder, id, "output", fonts!, names)
      await mkdir(index, { recursive: true })
      const file = join(index, "names.luc.gz")
      await writeFile(file, "an index")
      const minuteAgo = new Date(Date.now() - 60_000)
      await utimes(file, minuteAgo, minuteAgo)

      const past = driverOf(id, compilers[0]!, true)
      await build(await past.open(paper, options))
      expect(pathsIn("past", "names.luc.gz")).toHaveLength(1)
      await host.stop()
      expect(readFileSync(file, "utf8")).toBe("an index")
    } finally {
      vi.unstubAllEnvs()
    }
  },
  30_000
)

test("deletes what a crash left of older states", async () => {
  const { host, driverOf, compilers } = connect()
  const id = newId()
  const old = join(folder, id, "past", crypto.randomUUID())
  await mkdir(join(old, "files"), { recursive: true })
  await mkdir(join(folder, id, "output"))
  const past = driverOf(id, compilers[0]!, true)
  const session = await past.open(latex({ "main.tex": "Then" }), options)
  await build(session)
  // Not known which projects there are, and one build runs already.
  await host.tidy(async () => null)
  expect(existsSync(old)).toBe(false)
  expect(existsSync(join(folder, id, "output"))).toBe(true)
  expect(readdirSync(join(folder, id, "past"))).toHaveLength(1)
  await host.stop()
})

test("says which files the compiler does not get", async () => {
  const { host, driverOf, compilers } = connect()
  const files = latex({ "main.tex": "Hi", ".envrc": "x" })
  const session = await driverOf(newId(), compilers[0]!).open(files, options)
  const events = await build(session)
  expect(pdfOf(events)).toContain("(Hi)")
  expect(
    events.findLast((event) => event.type === "diagnostics")
  ).toMatchObject({ items: [{ severity: "info", file: { path: ".envrc" } }] })
  await host.stop()
})

test("a description of the person's own replaces ours", async () => {
  const own = join(folder, "compilers")
  await mkdir(own)
  const changed = { ...standIn(process.execPath), name: "Mine" }
  await writeFile(join(own, "mine.json"), JSON.stringify(changed))
  await writeFile(join(own, "broken.json"), "{")
  const list = listCompilers(await findToolchains(own, [ours, latexmk]))
  expect(list.compilers.map(({ name }) => name)).toEqual(["latexmk", "Mine"])
  expect(list.problems).toMatchObject([{ file: "broken.json" }])
  // The page learns no programs or arguments.
  expect(JSON.stringify(list)).not.toContain("compiler.mjs")
  expect(requests.getCompilers.output.parse(list)).toEqual(list)
})

test.each(["lualatex", "pdflatex", "xelatex"])(
  "offers only the installed %s to latexmk",
  async (engine) => {
    const dir = join(folder, engine)
    await mkdir(dir)
    await writeFile(
      join(dir, process.platform === "win32" ? engine + ".exe" : engine),
      "",
      { mode: 0o755 }
    )
    vi.stubEnv("PATH", dir)
    try {
      const manifest = await installedLatexmk([])
      expect(manifest.probe[0]).toBe(engine)
      expect(Object.keys(manifest.engineArgs!)).toEqual([engine])
    } finally {
      vi.unstubAllEnvs()
    }
  }
)

test.skipIf(process.platform !== "linux")(
  "the compiler host probes latexmk with only LuaLaTeX installed",
  async () => {
    const dir = mkdtempSync(join(cache, "unitex-lua-"))
    try {
      for (const name of ["latexmk", "lualatex"])
        await writeFile(join(dir, name), "#!/bin/sh\necho 'TeX Live 2026'\n", {
          mode: 0o755,
        })
      vi.stubEnv("PATH", dir)
      const { driverOf, compilers } = connect([latexmkPreset])
      const info = await driverOf(newId(), compilers[0]!).probe()
      expect(info.provides).toEqual([
        { language: "latex", engine: "lualatex", texlive: "2026" },
      ])
    } finally {
      vi.unstubAllEnvs()
      await rm(dir, { recursive: true })
    }
  }
)
