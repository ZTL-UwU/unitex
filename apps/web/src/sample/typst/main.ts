/**
 * Runs the real Typst driver for e2e/typst, which calls what is in
 * `typstTest` below. Not part of what users get.
 */
import "./expect.ts"
import type {
  BuildOptions,
  CompileEvent,
  CompileRequest,
  CompilerDriver,
  Session,
} from "@unitex/compiler-api"
import { compilerDriverContract } from "@unitex/compiler-api/contract"
import {
  createTypstDriver,
  type TypstDriverOptions,
} from "@unitex/compiler-typst"
import {
  hashContent,
  projectPath,
  type FileChange,
  type ProjectSnapshot,
} from "@unitex/project-model"

import { Viewer } from "./renderer.ts"

/** Text, or a binary file as base64. */
export type TestFiles = Record<string, string | { base64: string }>

export interface TestBuild {
  /** The types of the events, in order. */
  events: string[]
  last: CompileEvent
  items: Extract<CompileEvent, { type: "diagnostics" }>["items"]
  previews: { full: boolean; bytes: number }[]
  milliseconds: number
  /** From the log. */
  memoryMiB: number
}

const options: BuildOptions = {
  shellEscape: false,
  clean: false,
  timeoutMs: 60_000,
}

async function changesOf(files: TestFiles): Promise<FileChange[]> {
  return Promise.all(
    Object.entries(files).map(async ([path, file]): Promise<FileChange> => {
      if (typeof file === "string") {
        const content = { kind: "text", text: file } as const
        return { type: "write", path: projectPath(path), content }
      }
      const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))
      const content = {
        kind: "binary",
        hash: await hashContent(bytes),
        bytes,
      } as const
      return { type: "write", path: projectPath(path), content }
    })
  )
}

async function snapshot(files: TestFiles): Promise<ProjectSnapshot> {
  const changes = await changesOf(files)
  return {
    requirement: {
      language: "typst",
      version: "0.15.1",
      main: projectPath("main.typ"),
    },
    files: changes.flatMap((change) =>
      change.type === "write"
        ? [{ path: change.path, content: change.content }]
        : []
    ),
  }
}

/** One session with a viewer. */
class TestSession {
  readonly #session: Session
  readonly #viewer: Viewer
  #revision = 0

  constructor(session: Session, viewer: Viewer) {
    this.#session = session
    this.#viewer = viewer
  }

  async update(files: TestFiles, removed: string[] = []) {
    const changes = await changesOf(files)
    for (const path of removed) {
      changes.push({ type: "delete", path: projectPath(path) })
    }
    this.#session.update(changes)
    this.#revision++
  }

  async compile(
    request: Omit<CompileRequest, "revision"> & {
      /** Calls `cancel` this long after the start. */
      cancelAfterMs?: number
      /** Reads no events, as an owner that breaks the rules. */
      ignore?: boolean
    } = {}
  ): Promise<TestBuild> {
    const { cancelAfterMs, ignore, ...rest } = request
    const start = performance.now()
    const stream = this.#session.compile({ revision: this.#revision, ...rest })
    if (cancelAfterMs !== undefined) {
      setTimeout(() => this.#session.cancel(), cancelAfterMs)
    }
    const events: CompileEvent[] = []
    if (ignore) {
      // An export is refused for as long as the build runs.
      while (
        await this.exportPdf().then(
          () => false,
          () => true
        )
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    } else {
      for await (const event of stream) {
        if (event.type === "preview") this.#viewer.show(event.output)
        events.push(event)
      }
    }
    const log = events.flatMap((e) => (e.type === "log" ? [e.text] : [])).join()
    return {
      events: events.map(({ type }) => type),
      last: events.at(-1)!,
      items: events.findLast((e) => e.type === "diagnostics")?.items ?? [],
      previews: events.flatMap((e) =>
        e.type === "preview" && e.output.kind === "typst-vector"
          ? [{ full: e.output.full, bytes: e.output.data.length }]
          : []
      ),
      milliseconds: performance.now() - start,
      memoryMiB: Number(/(\d+) MiB/.exec(log)?.[1]),
    }
  }

  draw = () => this.#viewer.draw()

  async exportPdf() {
    const { revision, data, diagnostics } = await this.#session.export("pdf")
    let base64 = ""
    for (const byte of data ?? []) base64 += String.fromCharCode(byte)
    return { revision, base64: btoa(base64), items: diagnostics }
  }

  cancel = () => this.#session.cancel()
  close = () => this.#session.close()
}

const contractText = "Hello\n#pagebreak()\nSecond page"
let contractDriver: CompilerDriver | null = null

const contract = async () =>
  compilerDriverContract({
    createDriver: async () => (contractDriver ??= createTypstDriver()),
    project: await snapshot({ "main.typ": contractText }),
    broken: {
      changes: await changesOf({ "main.typ": `${contractText}\n#nosuch` }),
      at: { path: projectPath("main.typ"), line: 4 },
    },
    methods: [],
  })

/**
 * What this script gets from `new Function`. A test cannot try it itself,
 * because the policy does not apply to what Playwright evaluates.
 */
function tryEval(): string {
  try {
    return String(new Function("return 'allowed'")())
  } catch (error) {
    return (error as Error).name
  }
}

const typstTest = {
  evalInPage: tryEval(),
  contractNames: async () => (await contract()).map(({ name }) => name),
  runContract: async (name: string) =>
    (await contract()).find((item) => item.name === name)!.run(),

  createDriver: createTypstDriver,
  async open(
    files: TestFiles,
    driver?: CompilerDriver | TypstDriverOptions,
    buildOptions?: Partial<BuildOptions>
  ) {
    const { open } =
      driver && "open" in driver ? driver : createTypstDriver(driver)
    const session = await open(await snapshot(files), {
      ...options,
      ...buildOptions,
    })
    return new TestSession(session, await Viewer.open())
  },
}

export type TypstTest = typeof typstTest

declare global {
  var typstTest: TypstTest
  /** For tests that need the same one in several calls. */
  var keptDriver: CompilerDriver | undefined
  var keptSession: TestSession | undefined
}
globalThis.typstTest = typstTest
document.title = "ready"
