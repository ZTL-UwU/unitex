import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll } from "vitest"

import type {
  BuildOptions,
  CompileEvent,
  Diagnostic,
  Session,
} from "@unitex/compiler-api"
import {
  toolchainManifestSchema,
  type ToolchainManifest,
} from "@unitex/compiler-api/toolchain"
import {
  hashContent,
  projectPath,
  type FileContent,
  type ProjectPath,
  type ProjectSnapshot,
  type Requirement,
} from "@unitex/project-model"

import {
  createToolchainDriver,
  type ProjectFolder,
  type ToolchainDriverOptions,
} from "../src/driver.ts"

/**
 * Not in the system's folder for temporary files. TeX lists every folder above
 * the project, and stops with an error if something is deleted there meanwhile,
 * as other tests do all the time.
 */
const parent = fileURLToPath(
  new URL("../../../node_modules/.cache/compiler-node/", import.meta.url)
)
mkdirSync(parent, { recursive: true })
const temporary = mkdtempSync(join(parent, "test-"))
afterAll(() => rm(temporary, { recursive: true, force: true }))

/** With a space, as in "Application Support". */
export const temporaryFolder = () =>
  mkdtempSync(join(realpathSync(temporary), "unitex runner "))

export const text = (text: string): FileContent => ({ kind: "text", text })

/** Writes files without the checks that a real folder needs. */
export class TestFolder implements ProjectFolder {
  readonly root: string
  #written: ReadonlyMap<ProjectPath, FileContent> = new Map()

  constructor(root = join(temporaryFolder(), "project")) {
    this.root = root
  }

  async write(files: ReadonlyMap<ProjectPath, FileContent>) {
    await mkdir(this.root, { recursive: true })
    for (const path of this.#written.keys()) {
      if (!files.has(path)) await rm(join(this.root, path), { force: true })
    }
    for (const [path, content] of files) {
      if (this.#written.get(path) === content) continue
      const target = join(this.root, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(
        target,
        content.kind === "text" ? content.text : content.bytes
      )
    }
    this.#written = files
  }
}

export const latex = (
  files: Record<string, string>,
  { engine = "pdflatex", main = "main.tex" } = {}
): ProjectSnapshot =>
  snapshot(
    {
      language: "latex",
      engine,
      texlive: "2026",
      main: projectPath(main),
    } as Requirement,
    files
  )

export const typst = (
  files: Record<string, string>,
  main = "main.typ"
): ProjectSnapshot =>
  snapshot(
    { language: "typst", version: "0.15.1", main: projectPath(main) },
    files
  )

const snapshot = (
  requirement: Requirement,
  files: Record<string, string>
): ProjectSnapshot => ({
  requirement,
  files: Object.entries(files).map(([path, content]) => ({
    path: projectPath(path),
    content: text(content),
  })),
})

const samples = new URL("../../../samples/", import.meta.url)

/** One of the projects in `samples`. */
export async function sample(
  folder: string,
  requirement: unknown
): Promise<ProjectSnapshot> {
  const root = fileURLToPath(new URL(folder, samples))
  const files = []
  for (const entry of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const bytes = new Uint8Array(readFileSync(path))
    const isText = /\.(tex|typ|bib|sty|cls|csv|svg)$/.test(entry.name)
    files.push({
      path: projectPath(path.slice(root.length + 1).replaceAll("\\", "/")),
      content: isText
        ? text(new TextDecoder().decode(bytes))
        : { kind: "binary" as const, hash: await hashContent(bytes), bytes },
    })
  }
  return { requirement: requirement as Requirement, files }
}

export const manifest = (value: object): ToolchainManifest =>
  toolchainManifestSchema.parse(value)

/** D5 makes the real presets. */
export const latexmk = manifest({
  id: "latexmk",
  language: "latex",
  probe: ["pdflatex", "--version"],
  version: "TeX Live (\\d{4})",
  build: [
    ...["latexmk", "-norc", "-r", "{latexmkrc}"],
    ...["{engineArgs}", "{shellEscape}", "-synctex=1", "-file-line-error"],
    ...["-interaction=nonstopmode", "-outdir={out}", "{main}"],
  ],
  engineArgs: {
    pdflatex: ["-pdf"],
    xelatex: ["-pdfxe"],
    lualatex: ["-pdflua"],
  },
  shellEscape: { off: ["-no-shell-escape"], on: ["-shell-escape"] },
  output: "{out}/{jobname}.pdf",
  synctex: "{out}/{jobname}.synctex.gz",
  diagnostics: "latex-log",
})

export const typstCli = manifest({
  id: "typst",
  language: "typst",
  probe: ["typst", "--version"],
  version: "typst (\\S+)",
  build: [
    ...["typst", "compile", "--diagnostic-format", "short", "--root", "."],
    ...["--font-path", ".", "--ignore-system-fonts"],
    ...["{main}", "{out}/{jobname}.pdf"],
  ],
  output: "{out}/{jobname}.pdf",
  diagnostics: "typst-short",
})

/** A Node script in place of a compiler, for computers without one. */
export const standIn = (
  name: string,
  changes: Partial<Record<keyof ToolchainManifest, unknown>> = {}
): ToolchainManifest => {
  const script = fileURLToPath(new URL(`./stand-ins/${name}`, import.meta.url))
  return manifest({
    id: "stand-in",
    language: "latex",
    probe: [process.execPath, "--version"],
    build: [
      ...[process.execPath, script, "{engineArgs}", "{shellEscape}"],
      ...["{out}", "{jobname}.pdf", "{main}"],
    ],
    engineArgs: { pdflatex: ["--pdf"], lualatex: ["--lua"] },
    shellEscape: { off: ["--no-shell"], on: ["--shell"] },
    output: "{out}/{jobname}.pdf",
    synctex: "{out}/{jobname}.synctex.gz",
    diagnostics: "latex-log",
    ...changes,
  })
}

export const isInstalled = (program: string) =>
  process.env
    .PATH!.split(delimiter)
    .some((folder) => existsSync(join(folder, program)))

export const buildOptions: BuildOptions = {
  shellEscape: false,
  clean: false,
  timeoutMs: 60_000,
}

export const createDriver = (
  manifest: ToolchainManifest,
  options: Partial<ToolchainDriverOptions> = {}
) =>
  createToolchainDriver({
    manifest,
    folder: new TestFolder(),
    outputFolder: join(temporaryFolder(), "output"),
    ...options,
  })

export interface Outcome {
  events: CompileEvent[]
  last: CompileEvent
  items: Diagnostic[]
  log: string
  pdf: Uint8Array | null
}

/** Compiles once and gathers the events. */
export async function compile(
  session: Session,
  revision = 0,
  onEvent?: (event: CompileEvent) => void
): Promise<Outcome> {
  const events: CompileEvent[] = []
  for await (const event of session.compile({ revision })) {
    events.push(event)
    onEvent?.(event)
  }
  const find = <T extends CompileEvent["type"]>(type: T) =>
    events.filter(
      (event): event is Extract<CompileEvent, { type: T }> =>
        event.type === type
    )
  const preview = find("preview").at(-1)?.output
  return {
    events,
    last: events.at(-1)!,
    items: find("diagnostics").at(-1)?.items ?? [],
    log: find("log")
      .map(({ text }) => text)
      .join(""),
    pdf: preview?.kind === "pdf" ? preview.data : null,
  }
}

/** Opens a session, compiles once and closes it. */
export async function buildOnce(
  project: ProjectSnapshot,
  manifest: ToolchainManifest,
  {
    build = {},
    ...options
  }: Partial<ToolchainDriverOptions> & { build?: Partial<BuildOptions> } = {}
): Promise<Outcome> {
  const session = await createDriver(manifest, options).open(project, {
    ...buildOptions,
    ...build,
  })
  try {
    return await compile(session)
  } finally {
    await session.close()
  }
}
