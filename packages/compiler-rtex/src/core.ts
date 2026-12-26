import type { Processes } from "./processes.ts"
import { wasi, type WasiOptions } from "./wasi.ts"

/** Rows of a unit on a page, which counts from 1. */
export interface Fragment {
  page: number
  /** The first of the unit's rows here, from 1. */
  first_line: number
  xs: number[]
  baselines: number[]
}
export interface CoreDiagnostic {
  severity: "error" | "warning" | "info"
  file: string | null
  line: number | null
  message: string
  context: string | null
}
interface Versions {
  source_revision: number
  layout_version: number
}

/** A unit was typeset on its own: `par_id` is the number of its span. */
export interface UnitEvent {
  event: "ParagraphUpdate"
  par_id: number
  edit_id: number
  versions: Versions
  status: "ok" | "ok_degraded" | "error"
  fragments: Fragment[]
  pagination_stale: boolean
  diagnostics: CoreDiagnostic[]
}
/** A full run is over. */
export interface LayoutEvent {
  event: "LayoutUpdate"
  versions: Versions
  compile: { state: "Ok" | "CompiledWithErrors" | "Failed" }
  convergence: {
    state: "Converged" | "Converging" | "PassLimitReached" | "Stale"
    reasons?: string[]
    /** The first revision that the run has not seen. */
    pending_since?: number
  }
  pages_changed: { page: number }[]
  pages_total: number
  placements: { par_id: number; fragments: Fragment[] }[]
}
export type CoreEvent =
  | UnitEvent
  | LayoutEvent
  | { event: "Diagnostics"; source: string; items: CoreDiagnostic[] }
  | { event: "EngineState"; state: string; reason: string | null }
  | { event: "BackgroundScheduled"; par_id: number | null; edit_id: number }
  | {
      event: "PdfExported"
      job_id: number
      path: string | null
    }

/** What an edit led to. Units that it touched, added or removed get an event. */
export interface EditResult {
  edit_id: number
  source_revision: number
  outcome: { touched: number[]; added: number[]; removed: number[] }
  /** `fast` if it is typeset on its own, otherwise a full run follows. */
  routed: "fast" | "background" | "preamble"
  reasons: string[]
}
/** A piece of a file that is typeset on its own, in bytes. */
export interface Span {
  id: number
  range: { start: number; end: number }
}

/** The functions of core.wasm. Texts end with a zero, and have an owner. */
interface Exports {
  memory: WebAssembly.Memory
  _initialize?(): void
  rtex_alloc(length: number): number
  rtex_dealloc(at: number, length: number): void
  rtex_string_free(at: number): void
  rtex_session_open(config: number, error: number): number
  rtex_session_close(session: number): void
  rtex_session_set_document(session: number, path: number, text: number): number
  rtex_session_request_layout(session: number): void
  rtex_session_export_pdf(session: number, path: number): bigint
  rtex_session_spans(session: number, path: number): number
  rtex_session_poll(session: number, ms: number): number
  rtex_event_json(event: number): number
  rtex_event_dl_count(event: number): number
  rtex_event_dl(event: number, index: number, length: number): number
  rtex_event_free(event: number): void
}

/** Where the core has the project and what it makes of it. */
export const projectFolder = "/w/project"
export const buildFolder = "/w/build"

/**
 * A day. The session limits every run, because the core does not know when one is
 * paused, and could not say why it stopped one.
 */
const never = 24 * 60 * 60_000

/** realtime-tex: it decides what to typeset again, and where that belongs. */
export class Core {
  readonly #exports: Exports
  #session = 0

  constructor(
    module: WebAssembly.Module,
    processes: Processes,
    options: Omit<WasiOptions, "args" | "env">
  ) {
    const system = wasi({
      ...options,
      args: ["rtex"],
      env: {
        PATH: "/usr/bin",
        HOME: "/home/user",
        LC_ALL: "C",
        TMPDIR: "/tmp",
        RTEX_TEXDIR: "/rtex/tex",
      },
    })
    const { exports } = new WebAssembly.Instance(module, {
      wasi_snapshot_preview1: system.imports,
      rtex: processes.imports,
    })
    this.#exports = exports as unknown as Exports
    system.use(this.#exports.memory)
    processes.use(this.#exports.memory)
    this.#exports._initialize?.()
  }

  open(main: string) {
    const config = {
      project_root: projectFolder,
      build_dir: buildFolder,
      main_file: main,
      pass_timeout_ms: never,
      // Nothing stays in the build folder after a session.
      restore_layout: false,
    }
    const error = this.#exports.rtex_alloc(4)
    this.#session = this.#give(JSON.stringify(config), (at) =>
      this.#exports.rtex_session_open(at, error)
    )
    if (this.#session) return this.#exports.rtex_dealloc(error, 4)
    const { buffer } = this.#exports.memory
    throw new Error(
      this.#take(new DataView(buffer).getUint32(error, true)) || "No session"
    )
  }

  close() {
    if (this.#session) this.#exports.rtex_session_close(this.#session)
    this.#session = 0
  }

  setDocument(path: string, text: string): EditResult {
    const answer = this.#give(path, (at) =>
      this.#give(text, (textAt) =>
        this.#exports.rtex_session_set_document(this.#session, at, textAt)
      )
    )
    const result = JSON.parse(this.#take(answer)) as
      EditResult | { error: string }
    if ("error" in result) throw new Error(result.error)
    return result
  }

  requestLayout() {
    this.#exports.rtex_session_request_layout(this.#session)
  }

  /** Makes a PDF of its own. An event with this number tells the end. */
  exportPdf(path: string): number {
    return this.#give(path, (at) =>
      Number(this.#exports.rtex_session_export_pdf(this.#session, at))
    )
  }

  /** The pieces of a file. None if it is no part of the document. */
  spans(path: string): Span[] {
    const answer = this.#give(path, (at) =>
      this.#exports.rtex_session_spans(this.#session, at)
    )
    return JSON.parse(this.#take(answer)) as Span[]
  }

  /** Works for a moment. Gives an event, with its display lists, if there is one. */
  poll(): { event: CoreEvent; lists: Uint8Array<ArrayBuffer>[] } | null {
    const core = this.#exports
    if (!this.#session) return null
    const at = core.rtex_session_poll(this.#session, 0)
    if (!at) return null
    const event = JSON.parse(this.#text(core.rtex_event_json(at))) as CoreEvent
    const length = core.rtex_alloc(4)
    const count = core.rtex_event_dl_count(at)
    const lists = Array.from({ length: count }, (_, i) => {
      const list = core.rtex_event_dl(at, i, length)
      const { buffer } = core.memory
      const size = new DataView(buffer).getUint32(length, true)
      return new Uint8Array(buffer, list, size).slice()
    })
    core.rtex_dealloc(length, 4)
    core.rtex_event_free(at)
    return { event, lists }
  }

  #give<T>(text: string, use: (at: number) => T): T {
    const data = new TextEncoder().encode(`${text.replaceAll("\0", " ")}\0`)
    const at = this.#exports.rtex_alloc(data.length)
    new Uint8Array(this.#exports.memory.buffer, at, data.length).set(data)
    try {
      return use(at)
    } finally {
      this.#exports.rtex_dealloc(at, data.length)
    }
  }

  #text(at: number): string {
    const memory = new Uint8Array(this.#exports.memory.buffer)
    return new TextDecoder().decode(memory.subarray(at, memory.indexOf(0, at)))
  }

  /** Reads a text that is ours now. */
  #take(at: number): string {
    if (!at) return ""
    const text = this.#text(at)
    this.#exports.rtex_string_free(at)
    return text
  }
}
