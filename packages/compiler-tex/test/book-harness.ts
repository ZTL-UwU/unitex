import { requirePageList, requirePageOrder } from "./oracle.ts"
import { mountTexmf, PINNED_EPOCH_MS, PINNED_EPOCH_S } from "./mount.ts"
import type { StepResult } from "../src/types.ts"
// Shared real-engine harness for N2 verification scripts (Node and browser).
// Loads the unreleased live engine by path/URL so no GPL files live in this package.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import {
  ENGINE_FILES,
  resolveEngineLayout,
  type EngineLayout,
} from "./engine-layout.ts"
import {
  createCheckpointRunner,
  type CheckpointRunner,
  type RunnerOptions,
} from "../src/runner.ts"
import type {
  CheckpointId,
  EmscriptenFS,
  EngineBindings,
  LiveModule,
  PageEvent,
  RecordEvent,
  SourceVersion,
  StoreOptions,
  WriteEvent,
} from "../src/types.ts"
import {
  OnlineStopIndex,
  inputStackOf,
  reconstructAuxiliary,
  type IndexedPage,
} from "../src/live-stop.ts"

const decoder = new TextDecoder()
const encoder = new TextEncoder()

export { resolveEngineLayout, type EngineLayout }

export interface LoadedEngine {
  readonly wasmModule: WebAssembly.Module
  readonly createModule: (opts: Record<string, unknown>) => LiveModule
  readonly bindings: EngineBindings
  readonly formatBytes: Uint8Array
  readonly pagesLua: string
  readonly dlFiles: ReadonlyMap<string, Uint8Array>
}

export async function loadNodeEngine(
  layout: EngineLayout
): Promise<LoadedEngine> {
  const [{ default: createModule }, protocol, sourcesMod] = await Promise.all([
    import(
      pathToFileURL(join(layout.engineDir, ENGINE_FILES.glue)).href
    ) as Promise<{
      default: (opts: Record<string, unknown>) => LiveModule
    }>,
    import(
      pathToFileURL(join(layout.adapterDir, ENGINE_FILES.protocol)).href
    ) as Promise<{
      attach: EngineBindings["attach"]
      marks: EngineBindings["marks"]
    }>,
    import(
      pathToFileURL(join(layout.adapterDir, ENGINE_FILES.sources)).href
    ) as Promise<{
      source: EngineBindings["source"]
      move: EngineBindings["move"]
    }>,
  ])

  const wasmBytes = readFileSync(join(layout.engineDir, ENGINE_FILES.wasm))
  const wasmModule = await WebAssembly.compile(wasmBytes)
  const formatBytes = new Uint8Array(
    readFileSync(join(layout.engineDir, ENGINE_FILES.format))
  )
  const pagesLua = readFileSync(
    join(layout.luaDir, ENGINE_FILES.pagesLua),
    "utf8"
  )
  const dlFiles = new Map<string, Uint8Array>()
  for (const name of ENGINE_FILES.pageListLua) {
    dlFiles.set(name, new Uint8Array(readFileSync(join(layout.luaDir, name))))
  }

  return {
    wasmModule,
    createModule,
    bindings: {
      attach: protocol.attach,
      marks: protocol.marks,
      source: sourcesMod.source,
      move: sourcesMod.move,
    },
    formatBytes,
    pagesLua,
    dlFiles,
  }
}

export interface BookFixture {
  readonly name: string
  readonly main: string
  readonly env: Record<string, string>
  readonly sizes: ReadonlyMap<string, number>
  readonly assets: ReadonlyMap<string, Uint8Array>
  readonly texTexts: ReadonlyMap<string, string>
  readonly hooksPrefix: string
  readonly ini?: boolean
}

export function loadBookFixture(
  fixturesDir: string,
  name: string,
  formatBytes: Uint8Array
): BookFixture {
  const meta = JSON.parse(
    readFileSync(join(fixturesDir, `${name}.json`), "utf8")
  ) as {
    main: string
    env: Record<string, string>
    sizes: [string, number][]
    files: [string, number][]
  }
  const bin = new Uint8Array(readFileSync(join(fixturesDir, `${name}.bin`)))
  const assets = new Map<string, Uint8Array>()
  let at = 0
  for (const [p, n] of meta.files) {
    assets.set(p, bin.subarray(at, at + n))
    at += n
  }
  const formatPath = "/texmf-dist/web2c/lualatex.fmt"
  assets.set(formatPath, formatBytes)
  const sizes = new Map<string, number>(meta.sizes)
  sizes.set(formatPath, formatBytes.length)

  const hooksPrefix = String.raw`\AddToHook{begindocument/end}{\directlua{dofile("pages.lua")}}`
  const texTexts = new Map<string, string>()
  for (const [p, content] of assets) {
    if (p.startsWith("/doc/") && p.endsWith(".tex")) {
      const text =
        p === "/doc/" + meta.main
          ? hooksPrefix + decoder.decode(content)
          : decoder.decode(content)
      texTexts.set(p, text)
    }
  }

  return {
    name,
    main: meta.main,
    env: meta.env,
    sizes,
    assets,
    texTexts,
    hooksPrefix,
  }
}

export interface InstantiatedBook {
  readonly runner: CheckpointRunner
  readonly sources: Map<string, SourceVersion>
  readonly getLog: () => string
}

export function instantiateBook(
  engine: LoadedEngine,
  fixture: BookFixture,
  options?: {
    texOverrides?: ReadonlyMap<string, string>
    draft?: boolean
    recording?: boolean
    savePreamble?: boolean
    slowPageIntervalMs?: number
    store?: StoreOptions
    onPage?: RunnerOptions["onPage"]
    onRecord?: RunnerOptions["onRecord"]
  }
): InstantiatedBook {
  // Pin wall clock before instantiation so LuaTeX's startup random seed is deterministic.
  Date.now = () => PINNED_EPOCH_MS
  let log = ""
  const print = (line: string) => {
    log = (log + "\n" + line).slice(-4000)
  }
  const m = engine.createModule({
    thisProgram: "/usr/bin/luahbtex",
    stdin: () => null,
    print,
    printErr: print,
    instantiateWasm(
      imports: WebAssembly.Imports,
      done: (inst: WebAssembly.Instance, mod: WebAssembly.Module) => void
    ) {
      return done(
        new WebAssembly.Instance(engine.wasmModule, imports),
        engine.wasmModule
      )
    },
    preRun: [
      (mod: LiveModule) => {
        Object.assign(mod.ENV, fixture.env, {
          TZ: "UTC",
          SOURCE_DATE_EPOCH: String(PINNED_EPOCH_S),
          FORCE_SOURCE_DATE: "1",
        })
      },
    ],
  })

  const fs = m.FS as EmscriptenFS & Record<string, unknown>
  for (const dir of ["/usr/bin", "/doc", "/home/user", "/var/lib/texmf"]) {
    fs.mkdirTree(dir)
  }
  fs.writeFile("/usr/bin/luahbtex", new Uint8Array(1))
  mountTexmf(fs, fixture.sizes, (p) => {
    const b = fixture.assets.get(p)
    if (!b) throw new Error(`Missing fixture asset ${p}`)
    return b
  })
  fs.chdir("/doc")
  for (const [name, bytes] of engine.dlFiles) {
    fs.writeFile(name, bytes)
  }
  fs.writeFile("pages.lua", engine.pagesLua)

  const sources = new Map<string, SourceVersion>()
  for (const [p, content] of fixture.assets) {
    if (!p.startsWith("/doc/")) continue
    const dir = p.slice(0, p.lastIndexOf("/"))
    if (dir) fs.mkdirTree(dir)
    if (p.endsWith(".tex")) {
      const text =
        options?.texOverrides?.get(p) ?? fixture.texTexts.get(p) ?? ""
      const bytes = encoder.encode(text)
      fs.writeFile(p, bytes)
      sources.set(p, engine.bindings.source(bytes))
    } else {
      fs.writeFile(p, content)
      sources.set(p, { byteInput: true, bytes: content.slice(), starts: [] })
    }
  }

  const args = [
    "-no-shell-escape",
    "-interaction=nonstopmode",
    ...(fixture.ini
      ? ["--ini", "--halt-on-error"]
      : ["-progname=lualatex", "-fmt=lualatex"]),
    ...(options?.draft ? ["-draftmode"] : []),
    fixture.main,
  ]

  const runner = createCheckpointRunner(m, engine.bindings, sources, {
    args,
    recording: options?.recording ?? true,
    auxiliary: (p) => p.startsWith("/doc/") && !/\.(pdf|log)$/.test(p),
    savePreamble: options?.savePreamble,
    slowPageIntervalMs: options?.slowPageIntervalMs ?? 25,
    store: options?.store,
    onPage: options?.onPage,
    onRecord: options?.onRecord,
  })

  return { runner, sources, getLog: () => log }
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export interface PageDigest {
  readonly number: number
  readonly glyphs: string
  readonly links: string
}

export interface RunSummary {
  readonly pages: readonly PageDigest[]
  readonly auxiliary: ReadonlyMap<string, string>
}

export function pageDigestOf(page: PageEvent): PageDigest {
  return {
    number: page.number,
    glyphs: sha256(requirePageList(page)),
    links: sha256(JSON.stringify([page.links, page.destinations])),
  }
}

export function runCleanOracle(
  engine: LoadedEngine,
  fixture: BookFixture,
  texOverrides: ReadonlyMap<string, string>,
  draft = true,
  sample?: string
): RunSummary {
  const priorExitCode = process.exitCode
  const { runner, getLog } = instantiateBook(engine, fixture, {
    texOverrides,
    draft,
    recording: false,
    slowPageIntervalMs: 0,
  })
  const pages: PageEvent[] = []
  let closingWrites: readonly WriteEvent[]
  try {
    for (;;) {
      const out = runner.step({
        saveCheckpoints: false,
        saveTicks: false,
        recordOnTimeline: false,
      })
      for (const p of out.pages) pages.push(p)
      if (out.result.reason === "end") {
        // Keystroke 185 precedes the space separating the newly typed
        // beta command from f. Compare the entire nonstop-mode output.
        const unfinished =
          sample === "hott-r11-185" &&
          out.result.status === 1 &&
          getLog().includes(String.raw`<recently read> \betaf`) &&
          getLog().split("! ").length === 2
        // The Node glue writes the TeX status to process.exitCode. Only
        // the expected incomplete keystroke may leave a successful oracle.
        if (unfinished) process.exitCode = priorExitCode
        if (out.result.status && !unfinished) {
          throw new Error(
            `Clean oracle exit ${out.result.status}:\n${getLog()}`
          )
        }
        closingWrites = out.result.writes ?? []
        break
      }
    }
    requirePageOrder(pages)
    // Validate the append-only assumption on the independent run. A kept
    // suffix may have different absolute offsets after an earlier edit.
    const lengths = new Map<string, number>()
    for (const part of [...pages, { writes: closingWrites }]) {
      for (const write of part.writes) {
        if (write.truncate) lengths.set(write.path, 0)
        else if (write.bytes) {
          const length = lengths.get(write.path)
          if (length === undefined || length !== write.at)
            throw new Error("Non-append auxiliary write to " + write.path)
          lengths.set(write.path, length + write.bytes.length)
        }
      }
    }
    const auxMap = reconstructAuxiliary(pages, closingWrites)
    const auxiliary = new Map<string, string>()
    for (const [path, bytes] of auxMap) {
      const digest = sha256(runner.readOutput(path))
      if (digest !== sha256(bytes))
        throw new Error("Auxiliary events differ from file " + path)
      auxiliary.set(path, digest)
    }
    return {
      pages: pages.map(pageDigestOf),
      auxiliary,
    }
  } finally {
    runner.dispose()
  }
}

export function runFullWithIndex(
  runner: CheckpointRunner,
  getLog: () => string,
  options?: { saveTicks?: boolean }
): {
  index: OnlineStopIndex
  pageCheckpoints: Map<number, CheckpointId>
  pages: IndexedPage[]
  closingWrites: readonly WriteEvent[]
} {
  const pages: IndexedPage[] = []
  const pageCheckpoints = new Map<number, CheckpointId>()
  let exit: StepResult
  let closingWrites: readonly WriteEvent[]

  for (;;) {
    const out = runner.step({
      saveCheckpoints: true,
      saveTicks: options?.saveTicks ?? true,
      recordOnTimeline: true,
    })
    if (out.pages.length > 0) {
      if (out.pages.length !== 1 || !out.record || !out.checkpoint?.saved) {
        throw new Error(
          `Expected 1 page + record + saved checkpoint, got pages=${out.pages.length}, saved=${out.checkpoint?.saved}`
        )
      }
      const p = out.pages[0]!
      const cpId = out.checkpoint.id!
      const host = runner.inputState(cpId)!
      pageCheckpoints.set(p.number, cpId)
      pages.push({
        number: p.number,
        checkpointId: cpId,
        page: p,
        record: out.record,
        openStack: inputStackOf(host),
      })
    }
    if (out.result.reason === "end") {
      if (out.result.status) {
        throw new Error(`Book run exited ${out.result.status}:\n${getLog()}`)
      }
      exit = out.result
      closingWrites = out.result.writes ?? []
      break
    }
  }

  return {
    index: new OnlineStopIndex(pages, closingWrites, exit, runner.sources),
    pageCheckpoints,
    pages,
    closingWrites,
  }
}

export function compareWithOracle(
  indexedPages: readonly IndexedPage[],
  closingWrites: readonly WriteEvent[],
  oracle: RunSummary,
  label: string
): void {
  requirePageOrder(indexedPages)
  requirePageOrder(indexedPages.map((p) => p.page))
  requirePageOrder(oracle.pages)
  if (indexedPages.length !== oracle.pages.length) {
    throw new Error(
      `${label}: page count mismatch (${indexedPages.length} vs ${oracle.pages.length})`
    )
  }
  for (let i = 0; i < indexedPages.length; i++) {
    const actual = pageDigestOf(indexedPages[i]!.page)
    const exp = oracle.pages[i]!
    if (actual.glyphs !== exp.glyphs) {
      throw new Error(`${label}: page ${i + 1} RTDL glyphs differ`)
    }
    if (actual.links !== exp.links) {
      throw new Error(`${label}: page ${i + 1} links/destinations differ`)
    }
  }
  const actualAux = reconstructAuxiliary(
    indexedPages.map((p) => p.page),
    closingWrites
  )
  const actualKeys = [...actualAux.keys()].sort()
  const expectedKeys = [...oracle.auxiliary.keys()].sort()
  if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
    throw new Error(
      `${label}: auxiliary file set mismatch (${actualKeys.join(",")} vs ${expectedKeys.join(",")})`
    )
  }
  for (const path of expectedKeys) {
    const actualSha = sha256(actualAux.get(path)!)
    const expSha = oracle.auxiliary.get(path)!
    if (actualSha !== expSha) {
      throw new Error(`${label}: auxiliary file ${path} differs`)
    }
  }
}

export function makeTextSource(
  bindings: EngineBindings,
  text: string
): SourceVersion {
  return bindings.source(encoder.encode(text))
}

export type { RecordEvent }
