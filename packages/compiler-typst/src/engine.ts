import {
  initSync,
  TypstCompilerBuilder,
  TypstFontResolverBuilder,
  type IncrServer,
  type TypstCompiler,
  type TypstCompileWorld,
} from "@myriaddreamin/typst-ts-web-compiler"
import type { Diagnostic } from "@unitex/compiler-api"
import type { Bytes, FileContent, ProjectPath } from "@unitex/project-model"

import { ArchiveError, unpack } from "./archive.ts"
import {
  cjkFont,
  convertDiagnostics,
  messagesOf,
  type RawDiagnostic,
} from "./diagnostics.ts"
import { Fonts, isFontFile } from "./fonts.ts"
import { cjk, type Gap } from "./glyphs.ts"
import type {
  BuildResult,
  PackageArchive,
  Replies,
  Request,
} from "./messages.ts"
import { gapMessage } from "./text.ts"

/** For one package, and for all packages of a worker together. */
const packageLimits = { bytes: 64 * 2 ** 20, files: 20_000 }
const allPackagesLimit = 256 * 2 ** 20

/**
 * Forget what was not used in the last ten builds. Without this, a long session
 * runs out of memory.
 */
const maxCacheAge = 10

/** Kinds and formats that typst.ts only has numbers for. */
const pagedDocument = 0
const asObjects = 3
const asPdf = 1

/** What typst.ts returns, which it declares as `any`. */
type Raw = { hasError: boolean; diagnostics: RawDiagnostic[] }
type RawOutput = { result?: Bytes }

/** Text files that a document can show something of. */
const isShown = (path: string) =>
  /\.(typ|bib|csv|json|toml|txt|xml|ya?ml)$/i.test(path)

/**
 * Typst for one project, with the state of its preview. A call can take long
 * and cannot be interrupted, so this runs in a worker.
 */
export class Engine {
  readonly #compiler: TypstCompiler
  readonly #preview: IncrServer
  readonly #memory: WebAssembly.Memory
  readonly #files: Map<ProjectPath, FileContent>
  readonly #packages: Packages
  readonly #fonts: Fonts
  /** The last build, kept for an export of the same files. */
  #world: TypstCompileWorld | null = null

  private constructor(
    compiler: TypstCompiler,
    memory: WebAssembly.Memory,
    packages: Packages,
    fonts: Bytes[]
  ) {
    this.#compiler = compiler
    this.#preview = compiler.create_incr_server()
    this.#memory = memory
    this.#files = new Map()
    this.#packages = packages
    this.#fonts = new Fonts(fonts)
  }

  static async start(module: WebAssembly.Module, fonts: Bytes[]) {
    const { memory } = initSync({ module })
    const packages = new Packages()
    const builder = new TypstCompilerBuilder()
    await builder.set_access_model(
      null,
      () => 0,
      () => true,
      (path: string) => path,
      (path: string) => packages.readByPath(path)
    )
    await builder.set_package_registry(null, packages.resolve)
    const engine = new Engine(await builder.build(), memory, packages, fonts)
    await engine.#useFonts()
    return engine
  }

  async setExtraFonts(fonts: Bytes[]) {
    this.#fonts.extra = fonts
    await this.#useFonts()
  }

  async addPackages(archives: PackageArchive[]): Promise<Replies["packages"]> {
    const refused: Replies["packages"] = []
    for (const { name, data } of archives) {
      try {
        await this.#packages.add(name, data)
      } catch (error) {
        if (!(error instanceof ArchiveError)) throw error
        refused.push({ name, problem: error.problem })
      }
    }
    // typst.ts remembers that a package was missing. It forgets that only when
    // every file is mapped again and the caches are emptied.
    this.#forgetBuild()
    this.#compiler.reset_shadow()
    this.#compiler.evict_cache(0)
    for (const [path, content] of this.#files) this.#map(path, content)
    return refused
  }

  async build(request: Omit<Extract<Request, { type: "build" }>, "type">) {
    const { changes, main, output, full } = request
    const start = performance.now()
    for (const change of changes) {
      if (change.type === "write") {
        this.#files.set(change.path, change.content)
        this.#map(change.path, change.content)
      } else {
        this.#files.delete(change.path)
        this.#compiler.unmap_shadow(`/${change.path}`)
      }
    }
    if (changes.some(({ path }) => isFontFile(path))) {
      this.#fonts.setProject(this.#files)
      await this.#useFonts()
    }
    if (output === "vector" || changes.length > 0) this.#forgetBuild()
    this.#world ??= this.#compiler.snapshot("/", `/${main}`)
    const result = this.#run(this.#world, output, full)
    this.#compiler.evict_cache(maxCacheAge)

    if (!this.#files.has(main)) {
      for (const item of result.diagnostics) {
        if (!item.file) item.message = `main file not found: ${main}`
      }
    }
    result.diagnostics.push(...this.#fonts.problems, ...this.#gaps(main))
    return {
      ...result,
      milliseconds: performance.now() - start,
      memoryBytes: this.#memory.buffer.byteLength,
    } satisfies BuildResult
  }

  #run(world: TypstCompileWorld, output: "vector" | "pdf", full: boolean) {
    // Neither kind of output comes with the warnings, so ask for them first.
    // This is also what compiles. The rest reuses its result.
    const raw = world.compile(pagedDocument, asObjects) as Raw
    const diagnostics = convertDiagnostics(raw.diagnostics, this.#read)
    if (raw.hasError) return { diagnostics, data: null }

    if (output === "vector") {
      if (full) this.#preview.reset()
      const { result } = world.incr_compile(
        this.#preview,
        asObjects
      ) as RawOutput
      if (!result) throw new Error("Typst returned no preview")
      return { diagnostics, data: result }
    }
    try {
      const { result } = world.get_artifact(asPdf, asObjects) as RawOutput
      return { diagnostics, data: result ?? null }
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) throw error
      // Typst can refuse to write a PDF of a document that it can show.
      for (const message of messagesOf(error)) {
        diagnostics.push({
          severity: "error",
          message: `PDF export failed: ${message}`,
          file: null,
          range: null,
          hints: [],
        })
      }
      return { diagnostics, data: null }
    }
  }

  async #useFonts() {
    const builder = new TypstFontResolverBuilder()
    for (const font of this.#fonts.use()) builder.add_raw_font(font)
    const resolver = await builder.build()
    this.#compiler.set_fonts(resolver)
    resolver.free()
    this.#forgetBuild()
  }

  /** Typst itself does not say that a character has no glyph. */
  #gaps(main: ProjectPath): Diagnostic[] {
    const first = new Map<Gap["kind"], { gap: Gap; path: ProjectPath }>()
    const others = [...this.#files.keys()].filter(isShown).sort()
    for (const path of new Set([main, ...others])) {
      const content = this.#files.get(path)
      if (content?.kind !== "text") continue
      for (const gap of this.#fonts.gapsOf(content, /\.typ$/i.test(path))) {
        if (!first.has(gap.kind)) first.set(gap.kind, { gap, path })
      }
    }
    return Array.from(first.values(), ({ gap, path }) => ({
      severity: "warning",
      message: gapMessage(gap),
      file: { in: "project", path },
      range: {
        line: gap.line,
        column: gap.column,
        endLine: gap.line,
        endColumn: gap.endColumn,
      },
      hints: [],
      ...(gap.kind === cjk && {
        missing: { kind: "font", name: cjkFont },
      }),
    }))
  }

  readonly #read = (packageName: string, path: string) => {
    if (packageName) return decode(this.#packages.read(packageName, path))
    const content = this.#files.get(path.slice(1) as ProjectPath)
    return content?.kind === "text" ? content.text : decode(content?.bytes)
  }

  #map(path: ProjectPath, content: FileContent) {
    if (content.kind === "text") {
      this.#compiler.add_source(`/${path}`, content.text)
    } else this.#compiler.map_shadow(`/${path}`, content.bytes)
  }

  #forgetBuild() {
    this.#world?.free()
    this.#world = null
  }
}

const decode = (bytes: Uint8Array | undefined) =>
  bytes && new TextDecoder().decode(bytes)

/** Where Typst sees packages. A project path cannot contain a colon. */
const folder = "/:packages/"

/** The unpacked packages, by the folder that Typst sees them in. */
class Packages {
  readonly #files = new Map<string, Map<string, Bytes>>()
  #bytes = 0

  async add(name: string, archive: Bytes) {
    const files = await unpack(archive, {
      ...packageLimits,
      bytes: Math.min(packageLimits.bytes, allPackagesLimit - this.#bytes),
    })
    for (const { length } of files.values()) this.#bytes += length
    this.#files.set(name, files)
  }

  /** Called by typst.ts. Undefined means that there is no such package. */
  readonly resolve = (spec: {
    namespace: string
    name: string
    version: string
  }) => {
    const name = `@${spec.namespace}/${spec.name}:${spec.version}`
    return this.#files.has(name) ? folder + name : undefined
  }

  /** `path` starts with a slash. */
  read(name: string, path: string) {
    return this.#files.get(name)?.get(path.slice(1))
  }

  readByPath(path: string) {
    // Such as "/:packages/@preview/cetz:0.3.4/src/lib.typ".
    const match = /^(@[^/]+\/[^/]+)(\/.+)$/.exec(path.slice(folder.length))
    return path.startsWith(folder) && match
      ? this.read(match[1]!, match[2]!)
      : undefined
  }
}
