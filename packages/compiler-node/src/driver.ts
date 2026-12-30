import { createHash } from "node:crypto"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, delimiter, dirname, isAbsolute, join } from "node:path"

import {
  CompilerError,
  type BuildOptions,
  type CompileEvent,
  type CompileRequest,
  type CompilerDriver,
  type Diagnostic,
  type EngineInfo,
  type ExportResult,
  type ProvidedTarget,
  type Session,
} from "@unitex/compiler-api"
import type { ToolchainManifest } from "@unitex/compiler-api/toolchain"
import {
  texliveSchema,
  typstVersionSchema,
  type Bytes,
  type FileChange,
  type FileContent,
  type ProjectPath,
  type ProjectSnapshot,
} from "@unitex/project-model"

import { fillArguments, fillText, LooksLikeOption } from "./arguments.ts"
import { nameProblem, readDiagnostics } from "./diagnostics.ts"
import {
  buildEnvironment,
  findProgram,
  isInside,
  programFolders,
  readTexSettings,
  realPath,
  texSettingsArgument,
} from "./environment.ts"
import { EventQueue } from "./event-queue.ts"
import { writeLatexmkFiles } from "./latexmk.ts"
import { OutputFolder, TooLarge } from "./output-folder.ts"
import { runCommand } from "./run-command.ts"
import { Turns } from "./turns.ts"

/** Raise it when the same files can come out differently than before. */
const runnerVersion = 1

/** `chooseEngine` waits 10 seconds. */
const probeMs = 8000
/** How often the size of the output folder is checked. */
const sizeCheckMs = 500

type Files = ReadonlyMap<ProjectPath, FileContent>

/** The project's files on disk, where the compiler reads them. */
export interface ProjectFolder {
  /** Its absolute path. It exists once `write` has resolved. */
  readonly root: string
  /**
   * Makes the folder hold these files. When it resolves, they are all there.
   * After that, nothing changes the project's files until the next call: a build
   * reads them. The driver makes one call at a time for each `root`, also from
   * several sessions. Rejects if a file could not be written.
   */
  write(files: Files): Promise<void>
}

export interface BuildLimits {
  /** What the compiler prints. */
  printedBytes: number
  /** All files in the output folder. Checked twice a second. */
  folderBytes: number
  pdfBytes: number
}

const MiB = 2 ** 20
const defaultLimits: BuildLimits = {
  printedBytes: 16 * MiB,
  folderBytes: 1024 * MiB,
  pdfBytes: 256 * MiB,
}
const maxLogBytes = 32 * MiB
const maxSynctexBytes = 64 * MiB

export interface ToolchainDriverOptions {
  manifest: ToolchainManifest
  folder: ProjectFolder
  /**
   * An absolute path of the app's own for what builds of this project write. It
   * is not in the project's folder, and no other project uses it.
   */
  outputFolder: string
  /**
   * The output folder of other builds of the same project. If the person has no
   * index of fonts, a copy of theirs saves making one. Nothing else is read.
   */
  fontsFrom?: string
  /** More folders to look for programs in, before those of `PATH`. */
  programFolders?: string[]
  /** Other folders with files of a project. No program is started from them. */
  forbiddenFolders?: readonly string[]
  limits?: Partial<BuildLimits>
}

export interface ToolchainSession extends Session {
  /** The project's files in the latest preview. `readSynctex` needs them. */
  readonly previewFiles: readonly ProjectPath[]
}

export interface ToolchainDriver extends CompilerDriver {
  open(
    project: ProjectSnapshot,
    options: BuildOptions
  ): Promise<ToolchainSession>
}

/** Runs the compiler that a manifest describes, for one project. */
export function createToolchainDriver(
  options: ToolchainDriverOptions
): ToolchainDriver {
  const { manifest, folder, outputFolder } = options
  for (const path of [folder.root, outputFolder]) {
    if (!isAbsolute(path)) throw new Error(`Not an absolute path: ${path}`)
  }
  // TeX and Perl take lists of folders that are separated by this.
  if (outputFolder.includes(delimiter)) {
    throw new Error(`The output folder cannot contain "${delimiter}"`)
  }
  return {
    id: manifest.id,
    language: manifest.language,
    probe: async () => (await probe(options)).info,
    async open(project, buildOptions) {
      if (project.requirement.language !== manifest.language) {
        throw usage(
          `This driver does not build ${project.requirement.language}`
        )
      }
      const { info, tools } = await probe(options)
      if (!tools) {
        const { missing } = info
        const detail = "Not installed"
        throw new CompilerError({ reason: "missing", detail, missing })
      }
      const engine = chooseLatexEngine(project, manifest)
      const prefix = `${manifest.id}-${engine ?? "typst"}-`
      const name =
        prefix + shortHash([info.fingerprint, buildOptions.shellEscape])
      const output = await OutputFolder.open(
        outputFolder,
        name,
        (other) =>
          other !== name &&
          other.startsWith(prefix) &&
          other.length === name.length
      )
      try {
        const root = await realPath(folder.root)
        if (isInside(output.path, root) || isInside(root, output.path)) {
          throw usage("The output folder must be outside the project's folder")
        }
        if (buildOptions.clean) await output.clear()
      } catch (error) {
        output.release()
        throw error
      }
      return new LocalSession(project, buildOptions, {
        ...options,
        ...tools,
        limits: { ...defaultLimits, ...options.limits },
        engineArgs: (engine && manifest.engineArgs?.[engine]) ?? [],
        output,
      })
    },
  }
}

interface Tools {
  /** The program of `manifest.build`. */
  program: string
  /** For the `PATH` of a build. */
  folders: string[]
  /** Null without TeX Live. */
  texSettings: Record<string, string> | null
  /** True when `probe` identifies MiKTeX. */
  isMiktex: boolean
}

/** `tools` is null if something is missing. */
async function probe(
  options: ToolchainDriverOptions
): Promise<{ info: EngineInfo; tools: Tools | null }> {
  const { manifest, forbiddenFolders = [] } = options
  const forbidden = await Promise.all(
    [options.folder.root, options.outputFolder, ...forbiddenFolders].map(
      realPath
    )
  )
  const names = [manifest.build[0]!, manifest.probe[0]!]
  const folders = await programFolders(
    [
      ...(options.programFolders ?? []),
      // latexmk looks for the other tools itself.
      ...names.filter((name) => isAbsolute(name)).map((name) => dirname(name)),
    ],
    forbidden
  )
  const [program, probeProgram] = await Promise.all(
    names.map((name) => findProgram(name, folders, forbidden))
  )
  const info: EngineInfo = {
    name: manifest.name ?? manifest.id,
    version: null,
    provides: [],
    incremental: false,
    missing: [],
  }
  if (!program || !probeProgram) {
    const missing = names.filter((_, i) => ![program, probeProgram][i])
    info.missing = [...new Set(missing)].map((name) => ({
      kind: "toolchain",
      name: basename(name),
    }))
    return { info, tools: null }
  }

  const kpsewhich =
    manifest.language === "latex" &&
    (await findProgram("kpsewhich", folders, forbidden))

  // Nothing of a project is in here.
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "unitex-probe-")))
  try {
    const env = buildEnvironment({
      language: manifest.language,
      shellEscape: false,
      folders,
    })
    const asked = runProbe(probeProgram, manifest.probe.slice(1), cwd, env)
    const checked = checkLatexmk(manifest, program, cwd, env)
    const expanded = kpsewhich
      ? runProbe(kpsewhich, [texSettingsArgument], cwd, env)
      : null
    // All, because the folder is removed after this.
    await Promise.allSettled([asked, checked, expanded])
    await checked
    const texSettings = readTexSettings((await expanded) ?? "")
    const printed = await asked
    const match = manifest.version && new RegExp(manifest.version).exec(printed)
    const version = (match && match[1]) || null
    info.version = version
    info.provides = findTargets(manifest, version)
    info.fingerprint = shortHash([
      runnerVersion,
      manifest,
      program,
      probeProgram,
      printed,
    ])
    const isMiktex = manifest.language === "latex" && /MiKTeX/.test(printed)
    return { info, tools: { program, folders, texSettings, isMiktex } }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5 })
  }
}

/** Rejects if this version of latexmk does not work with our files. */
async function checkLatexmk(
  manifest: ToolchainManifest,
  program: string,
  cwd: string,
  env: Record<string, string>
) {
  const end = manifest.build.indexOf("{latexmkrc}")
  if (end < 0) return
  const { latexmkrc, env: ours } = await writeLatexmkFiles(cwd, false)
  const args = fillArguments(manifest.build.slice(1, end + 1), {
    texts: { latexmkrc, main: "main.tex", jobname: "main", out: cwd },
    lists: { engineArgs: [], shellEscape: [] },
  })
  // Again, because the manifest can have it after the part that is used here.
  await runProbe(program, [...args, "-norc", "-version"], cwd, {
    ...env,
    ...ours,
  })
}

async function runProbe(
  program: string,
  args: string[],
  cwd: string,
  env: Record<string, string>
): Promise<string> {
  let printed = ""
  const failed = (detail: string) =>
    new CompilerError({
      reason: "crash",
      detail: `${basename(program)}: ${detail}\n${printed.slice(-1000)}`,
    })
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(failed(`No answer in ${probeMs} ms`)),
    probeMs
  )
  const decoder = new TextDecoder()
  try {
    const code = await runCommand(
      { program, args, cwd, env },
      {
        signal: controller.signal,
        onOutput(chunk) {
          printed += decoder.decode(chunk, { stream: true })
          if (printed.length > MiB) controller.abort(failed("Prints too much"))
        },
      }
    )
    controller.signal.throwIfAborted()
    if (code !== 0) throw failed(`Ended with ${code}`)
    return printed
  } finally {
    clearTimeout(timer)
  }
}

function findTargets(
  { language, engineArgs }: ToolchainManifest,
  version: string | null
): ProvidedTarget[] {
  if (language === "typst") {
    const parsed = typstVersionSchema.safeParse(version)
    return parsed.success ? [{ language, version: parsed.data }] : []
  }
  const parsed = texliveSchema.safeParse(version)
  const texlive = parsed.success ? parsed.data : null
  return engineNames(engineArgs).map((engine) => ({
    language,
    engine,
    texlive,
  }))
}

type EngineArgs = NonNullable<ToolchainManifest["engineArgs"]>
const engineNames = (engineArgs: EngineArgs = {}) =>
  Object.keys(engineArgs) as (keyof EngineArgs)[]

/** The project's own engine, or another one for an approximate result. */
function chooseLatexEngine(
  { requirement }: ProjectSnapshot,
  { engineArgs }: ToolchainManifest
) {
  if (requirement.language !== "latex") return null
  const engines = engineNames(engineArgs)
  const { engine } = requirement
  return engines.includes(engine) ? engine : (engines[0] ?? null)
}

const shortHash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12)

interface SessionSetup extends Tools {
  fontsFrom?: string
  manifest: ToolchainManifest
  folder: ProjectFolder
  limits: BuildLimits
  engineArgs: string[]
  output: OutputFolder
}

interface Running {
  controller: AbortController
  /** Resolves when nothing of it runs any more. */
  ended: Promise<void>
  end(): void
}

interface BuildResult {
  diagnostics: Diagnostic[]
  pdf: Bytes | null
  synctex: { data: Bytes; root: string } | null
}

interface Latest {
  revision: number
  files: Files
  /** Null until it has finished. The PDF is still in the output folder. */
  result: { diagnostics: Diagnostic[]; hasPdf: boolean } | null
}

interface Report {
  stage(stage: "queued" | "running"): void
  log(text: string): void
}

/** By project folder, because a build must not see the files of another one. */
const folderTurns = new Turns()

class LocalSession implements ToolchainSession {
  previewFiles: readonly ProjectPath[] = []

  readonly #main: ProjectPath
  readonly #files = new Map<ProjectPath, FileContent>()
  readonly #options: BuildOptions
  readonly #setup: SessionSetup

  #running: Running | null = null
  /** Set once only `close` works. */
  #ended: "failed" | "closed" | null = null
  #latest: Latest | null = null

  constructor(
    project: ProjectSnapshot,
    options: BuildOptions,
    setup: SessionSetup
  ) {
    this.#main = project.requirement.main
    for (const { path, content } of project.files)
      this.#files.set(path, content)
    this.#options = options
    this.#setup = setup
  }

  update(changes: FileChange[]) {
    this.#checkUsable()
    for (const change of changes) {
      if (change.type === "write") this.#files.set(change.path, change.content)
      else this.#files.delete(change.path)
    }
  }

  compile({ revision }: CompileRequest): AsyncIterable<CompileEvent> {
    const running = this.#start()
    const files = new Map(this.#files)
    const latest: Latest = { revision, files, result: null }
    this.#latest = latest
    const events = new EventQueue()
    const report: Report = {
      stage: (stage) => events.push({ type: "progress", stage }),
      log: (text) => events.push({ type: "log", text }),
    }
    this.#run(running, latest, report).then(
      ({ diagnostics, pdf, synctex }) => {
        events.push({ type: "diagnostics", items: diagnostics })
        if (pdf) {
          this.previewFiles = [...files.keys()]
          const output = {
            kind: "pdf" as const,
            data: pdf,
            ...(synctex && { synctex }),
          }
          events.push({ type: "preview", revision, output })
        }
        events.push({ type: "done", revision, ok: !hasError(diagnostics) })
      },
      (error: CompilerError) => {
        const { failure } = error
        events.push(
          failure
            ? { type: "failed", revision, ...failure }
            : { type: "cancelled", revision }
        )
      }
    )
    return events
  }

  async export(): Promise<ExportResult> {
    this.#checkUsable()
    const latest = this.#latest
    if (!latest) throw usage("Nothing was compiled yet")
    const running = this.#start()
    const { revision, result } = latest
    const kept = result?.hasPdf ? await this.#readPdf().catch(() => null) : null
    if (result && (kept || !result.hasPdf)) {
      this.#finish(running)
      return { revision, data: kept, diagnostics: result.diagnostics }
    }
    const { pdf, diagnostics } = await this.#run(running, latest)
    return { revision, data: pdf, diagnostics }
  }

  cancel() {
    this.#running?.controller.abort(cancelled())
  }

  async close() {
    this.#ended = "closed"
    this.cancel()
    await this.#running?.ended
    this.#setup.output.release()
  }

  #checkUsable() {
    if (this.#ended) throw usage(`The session has ${this.#ended}`)
  }

  #start(): Running {
    this.#checkUsable()
    if (this.#running) throw usage("Another compile or export is running")
    let end!: () => void
    const ended = new Promise<void>((resolve) => (end = resolve))
    const controller = new AbortController()
    return (this.#running = { controller, ended, end })
  }

  #finish(running: Running) {
    this.#running = null
    running.end()
  }

  /** Rejects with a `CompilerError`, and only when nothing runs any more. */
  async #run(
    running: Running,
    latest: Latest,
    report: Report = { stage() {}, log() {} }
  ): Promise<BuildResult> {
    const { controller } = running
    const { signal } = controller
    const { timeoutMs } = this.#options
    const timer = setTimeout(() => {
      const detail = `Stopped after ${timeoutMs} ms`
      controller.abort(new CompilerError({ reason: "timeout", detail }))
    }, timeoutMs)
    let endTurn: (() => void) | null = null
    try {
      const { root } = this.#setup.folder
      const key = await realPath(root)
      if (!folderTurns.isFree(key)) report.stage("queued")
      endTurn = await folderTurns.take(key, signal)
      const result = await this.#build(latest.files, controller, report)
      signal.throwIfAborted()
      const { diagnostics, pdf } = result
      latest.result = { diagnostics, hasPdf: pdf !== null }
      return result
    } catch (reason) {
      const cause: unknown = signal.aborted ? signal.reason : reason
      const error = cause instanceof CompilerError ? cause : crash(cause)
      if (error.failure) this.#ended ??= "failed"
      throw error
    } finally {
      clearTimeout(timer)
      endTurn?.()
      this.#finish(running)
    }
  }

  async #build(
    files: Files,
    controller: AbortController,
    report: Report
  ): Promise<BuildResult> {
    const { manifest, folder, output, program, folders } = this.#setup
    const { texSettings } = this.#setup
    const { signal } = controller
    const { shellEscape } = this.#options
    const isLatex = manifest.language === "latex"

    signal.throwIfAborted()
    await folder.write(files)
    signal.throwIfAborted()
    const root = await realpath(folder.root)
    await output.prepare(isLatex ? foldersOf(files.keys()) : [])
    if (texSettings) {
      const caches = texSettings.TEXMFCACHE?.split(delimiter) ?? []
      await output.prepareFonts(caches, this.#setup.fontsFrom)
    }
    let env = buildEnvironment({
      language: manifest.language,
      shellEscape: shellEscape && manifest.shellEscape !== undefined,
      folders,
      ...(texSettings && {
        texFolders: { settings: texSettings, writable: output.fonts },
      }),
    })
    // Otherwise TeX puts this file into the project's folder.
    if (isLatex) env.MISSFONT_LOG = join(output.path, "missfont.log")
    let latexmkrc = ""
    if (manifest.build.includes("{latexmkrc}")) {
      const ours = await writeLatexmkFiles(output.tools, shellEscape, {
        isMiktex: this.#setup.isMiktex,
      })
      env = { ...env, ...ours.env }
      latexmkrc = ours.latexmkrc
    }

    let args: string[]
    try {
      if (isLatex && this.#jobname.startsWith("-")) {
        throw new LooksLikeOption(this.#jobname)
      }
      args = fillArguments(manifest.build.slice(1), {
        texts: { ...this.#texts, latexmkrc },
        lists: {
          engineArgs: this.#setup.engineArgs,
          shellEscape: manifest.shellEscape?.[shellEscape ? "on" : "off"] ?? [],
        },
      })
    } catch (error) {
      if (!(error instanceof LooksLikeOption)) throw error
      return {
        diagnostics: [nameProblem(this.#main)],
        pdf: null,
        synctex: null,
      }
    }

    const before = await output.stamp(this.#pdfPath)
    report.stage("running")
    const command = { program, args, cwd: root, env }
    const { code, printed } = await this.#execute(command, controller, report)

    const isNew = (await output.stamp(this.#pdfPath)) !== before
    const pdf = code === 0 || isNew ? await this.#readPdf() : null
    const diagnostics = await readDiagnostics({
      format: manifest.diagnostics,
      program: basename(program),
      code,
      printed,
      files,
      root,
      outputFolder: output.path,
      hasPdf: pdf !== null,
      readLog: (extension) =>
        output
          .read(this.#pdfPath.replace(/\.[^./\\]*$/, extension), maxLogBytes)
          .catch(() => null),
    })
    const synctexPath = pdf && manifest.synctex
    const synctex = synctexPath
      ? await output
          .read(fillText(synctexPath, this.#texts), maxSynctexBytes)
          .catch(() => null)
      : null
    return { diagnostics, pdf, synctex: synctex && { data: synctex, root } }
  }

  /** Runs the compiler within the limits. */
  async #execute(
    command: Parameters<typeof runCommand>[0],
    controller: AbortController,
    report: Report
  ): Promise<{ code: number; printed: Uint8Array }> {
    const { output, limits } = this.#setup
    const stop = (detail: string) => controller.abort(crash(detail))
    const chunks: Uint8Array[] = []
    let length = 0
    const decoder = new TextDecoder()
    const sizeTimer = setInterval(() => {
      void output.size().then((bytes) => {
        if (bytes > limits.folderBytes) stop("Wrote too much")
      })
    }, sizeCheckMs)
    try {
      const code = await runCommand(command, {
        signal: controller.signal,
        onOutput(chunk) {
          length += chunk.length
          if (length > limits.printedBytes) return stop("Printed too much")
          chunks.push(chunk)
          report.log(decoder.decode(chunk, { stream: true }))
        },
      })
      controller.signal.throwIfAborted()
      if (code === null) throw crash("Ended by a signal")
      await output.finish()
      return { code, printed: Buffer.concat(chunks) }
    } catch (error) {
      // Files that were cut off would confuse the next build.
      await output.stop()
      throw error
    } finally {
      clearInterval(sizeTimer)
    }
  }

  get #jobname() {
    return this.#main
      .slice(this.#main.lastIndexOf("/") + 1)
      .replace(/\.[^.]*$/, "")
  }

  get #texts() {
    return {
      main: this.#main,
      jobname: this.#jobname,
      out: this.#setup.output.path,
    }
  }

  get #pdfPath() {
    return fillText(this.#setup.manifest.output, this.#texts)
  }

  async #readPdf(): Promise<Bytes | null> {
    const { output, limits } = this.#setup
    try {
      return await output.read(this.#pdfPath, limits.pdfBytes)
    } catch (error) {
      throw error instanceof TooLarge ? crash("The PDF is too large") : error
    }
  }
}

/** Every folder that has a file in it, without the root. */
const foldersOf = (paths: Iterable<string>) =>
  new Set(
    Array.from(paths, (path) => path.slice(0, path.lastIndexOf("/") + 1))
      .filter(Boolean)
      .map((folder) => folder.slice(0, -1))
  )

const hasError = (items: Diagnostic[]) =>
  items.some(({ severity }) => severity === "error")

const usage = (detail: string) => new CompilerError({ reason: "usage", detail })

const cancelled = () =>
  new CompilerError({ reason: "cancelled", detail: "Stopped" })

const crash = (cause: unknown) =>
  new CompilerError({ reason: "crash", detail: String(cause) })
