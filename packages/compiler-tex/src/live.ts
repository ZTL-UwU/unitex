import type { Diagnostic } from "@unitex/compiler-api"
import { changedWrites } from "./comparison.ts"
import { distinct, limit, readAll } from "./diagnostics.ts"
import { folder, type Engine } from "./engine.ts"
import {
  inputStackOf,
  OnlineStopIndex,
  type IndexedPage,
  type OnlineStopSession,
} from "./live-stop.ts"
import { KeptCheckpoints } from "./kept.ts"
import type { Refusal } from "./lua/policy.ts"
import type { Pages } from "./pages.ts"
import { Candidates, editsBetween, firstEligible, type Edit } from "./plan.ts"
import type { LineRange, StepOutcome } from "./runner.ts"
import type {
  PageEvent,
  SourceVersion,
  StepResult,
  WriteEvent,
} from "./types.ts"

interface Entry extends IndexedPage {
  readonly lua: string | undefined
  readonly lines: ReadonlyMap<string, LineRange>
  readonly printed: number
}

interface Complete {
  index: OnlineStopIndex
  candidates: Candidates
  entries: readonly Entry[]
  output: string
  draft: boolean
}

interface Comparison {
  previous: Complete
  check: OnlineStopSession
  edits: Edit[]
  onto: number
  earliest: number
}

export interface Stop {
  after: number
  onto: number
  kept: number
  errors: number
}

/** Internal evidence for the replay tests. Never sent in compile events. */
export class LiveStats {
  jumps = 0
  stops = 0
  checked = 0
  differences = 0
  resumed = 0
  last?: Stop
  refused?: Refusal
  blocker?: string
}

function move(lines: Entry["lines"], edits: Edit[]) {
  const moved = new Map(lines)
  for (const { path, end, oldEnd } of edits) {
    const range = lines.get(path)
    if (!range || end === oldEnd) continue
    const by = end - oldEnd
    moved.set(path, {
      minLine: range.minLine + by,
      maxLine: range.maxLine + by,
    })
  }
  return moved
}

/** With the line that it has after the edits. */
function shift(item: Diagnostic, edits: Edit[]): Diagnostic {
  const { file, range } = item
  if (file?.in !== "project" || !range) return item
  const edit = edits.find((e) => e.path === folder + file.path)
  if (!edit || range.line < edit.oldEnd) return item
  const by = edit.end - edit.oldEnd
  const message = item.message.replace(
    /(on input line |at lines? )(\d+)(?:--(\d+))?/,
    (match, place, first, last) =>
      Number(first) === range.line
        ? place + (range.line + by) + (last ? "--" + (Number(last) + by) : "")
        : match
  )
  return {
    ...item,
    message,
    range: {
      ...range,
      line: range.line + by,
      ...(range.endLine && { endLine: range.endLine + by }),
    },
  }
}

function sameWrites(a: readonly WriteEvent[], b: readonly WriteEvent[]) {
  const changed = new Set<string>()
  changedWrites(a, b, changed)
  return !changed.size
}

function samePage(a: PageEvent, b: PageEvent) {
  return (
    a.bytes?.length === b.bytes?.length &&
    !a.bytes?.some((v, i) => v !== b.bytes![i]) &&
    JSON.stringify([a.links, a.destinations, a.unfollowed]) ===
      JSON.stringify([b.links, b.destinations, b.unfollowed]) &&
    sameWrites(a.writes, b.writes)
  )
}

/**
 * Keep a complete reference run apart from the real execution prefix. A
 * cancellation can leave the latter anywhere, including halfway through
 * checking a suffix. Never treat a provisional page as a new checkpoint.
 */
export class LiveEdits {
  readonly stats = new LiveStats()
  /** The page of the cursor, one-based. Zero if it is not known. */
  focus = 0
  #cursor?: { path: string; line: number }
  /** Where the cursor was last, as a path in the engine. */
  get place() {
    return this.#cursor
  }
  /** The text files that the last run began with. */
  #sources?: ReadonlyMap<string, SourceVersion>
  /** The lines of each page, as the last run that came there read them. */
  readonly #lines: (ReadonlyMap<string, LineRange> | undefined)[] = []
  #complete?: Complete
  kept?: KeptCheckpoints

  reset() {
    this.kept = undefined
    this.#complete = undefined
    this.#comparison = undefined
    this.#checking = undefined
    this.#prefix = []
  }

  reserve(count: number) {
    return this.#complete?.entries.slice(count).map((p) => p.checkpointId)
  }

  #prefix: Entry[] = []
  #comparison?: Comparison
  #checking?: {
    entries: readonly Entry[]
    first: number
    closing: readonly WriteEvent[]
  }
  #exit?: StepResult

  /** The first page that has read as far as this line, or 0. */
  pageOf(path: string, line: number) {
    return (
      1 +
      this.#lines.findIndex((lines) => (lines?.get(path)?.maxLine ?? 0) >= line)
    )
  }

  /** The cursor is there now, so an edit is likely. */
  moveTo(engine: Engine, path: string, line: number) {
    this.#cursor = { path, line }
    this.focus = this.pageOf(path, line)
    if (this.focus) engine.runner.setPlace(this.focus)
  }

  begin(engine: Engine, count: number) {
    this.kept = undefined
    this.#exit = undefined
    this.#comparison = undefined
    this.#checking = undefined
    this.stats.refused = engine.lua.state.refused
    this.stats.resumed = count
    this.stats.last = undefined
    this.stats.blocker = undefined
    this.#prefix.length = Math.min(count, this.#prefix.length)
    const previous = this.#complete
    const { runner } = engine
    const edits =
      previous && editsBetween(previous.index.project, runner.sources)
    // A pass with different binary inputs (usually the new auxiliary
    // files) cannot join this reference. Release its histories now.
    if (edits === null) this.#complete = undefined
    // The newest edit, as an older one may be of somebody else, far away. A run
    // without one, for the references, needs the same checkpoints once more.
    const sources = new Map(
      [...runner.sources].filter(([, { byteInput }]) => !byteInput)
    )
    const [edit] = (this.#sources && editsBetween(this.#sources, sources)) ?? []
    this.#sources = sources
    if (edit) this.#cursor = { path: edit.path, line: edit.first }
    if (this.#cursor) {
      const { path, line } = this.#cursor
      this.moveTo(engine, path, line)
      runner.watchParagraph(path, line)
    }
    if (!previous || !edits?.length || count !== this.#prefix.length) {
      this.stats.blocker = !previous
        ? "no reference"
        : !edits
          ? "inputs"
          : !edits.length
            ? "unchanged"
            : "missing prefix"
      return
    }
    let common = 0
    while (common < count && previous.entries[common] === this.#prefix[common])
      common++
    const check = previous.index.beginRun(common, runner.sources, {
      auditedLuaAndCallbacks: true,
      recoveredErrors: true,
    })
    this.#comparison = {
      previous,
      check,
      edits,
      onto: common,
      earliest: firstEligible(previous.entries, edits),
    }
    // Replay just the records of work interrupted by earlier edits. The
    // original source stack may refer to an intermediate version here.
    for (let i = common; i < count; i++) {
      const p = this.#prefix[i]!
      check.observePage(p.number, p.page, p.record, p.openStack, false, common)
    }
  }

  observe(
    engine: Engine,
    out: StepOutcome,
    pages: Pages,
    files: Iterable<string>
  ): Diagnostic[] | null {
    const { result, record, checkpoint } = out
    if (result.reason === "end") this.#exit = result
    if (engine.lua.state.refused) this.stats.refused = engine.lua.state.refused
    if (!out.pages.length) return null
    const page = out.pages[0]!
    if (out.pageLines) this.#lines[page.number - 1] = out.pageLines
    if (this.#checking) {
      const old = this.#checking.entries[page.number - this.#checking.first]
      this.stats.checked++
      if (!old || !samePage(old.page, page) || out.pages.length !== 1)
        this.stats.differences++
    }
    if (
      !record ||
      out.pages.length !== 1 ||
      this.#prefix.length !== page.number - 1
    )
      return null
    const id = checkpoint?.id
    const entry: Entry = {
      number: page.number,
      checkpointId: id ?? -1,
      page,
      record,
      openStack: inputStackOf(engine.inputState(id)),
      lines: out.pageLines ?? new Map(),
      lua: engine.lua.boundary,
      printed: engine.output.length,
    }
    this.#prefix.push(entry)
    const comparison = this.#comparison
    if (!comparison || result.reason === "end") return null
    const { check, previous, edits, earliest } = comparison
    const { entries } = previous
    const match =
      engine.isDrafting !== previous.draft
        ? { blocker: "output mode" }
        : !edits.every((e) => engine.runner.hasDelivered(e.path, e.end))
          ? { blocker: "before-edit" }
          : !Number.isFinite(earliest)
            ? { blocker: "unseen source" }
            : previous.candidates.candidate(
                Math.max(comparison.onto, earliest - 1),
                entry
              )
    if (match.onto !== undefined) comparison.onto = match.onto
    const { onto } = comparison
    const decision = check.observePage(
      page.number,
      page,
      record,
      entry.openStack,
      match.onto !== undefined,
      onto
    )
    this.stats.blocker =
      decision.blocker === "before-edit" ? match.blocker : decision.blocker
    if (!decision.stop) return null

    const old = entries[onto - 1]!
    const kept = entries.slice(onto)
    const suffixErrors =
      (previous.index.tail?.close?.errors ?? 0) - (old.record.errors ?? 0)
    const errors = (record.errors ?? 0) + suffixErrors
    const project = [...files]
    const prefix = distinct(readAll(engine.output, project, engine.home))
    // Read as one text: the rest alone does not say which files were open, and
    // may begin halfway through a warning. Only the rest has old lines.
    const known = new Set(prefix.map((item) => JSON.stringify(item)))
    const all = distinct(
      readAll(
        engine.output + previous.output.slice(old.printed),
        project,
        engine.home
      )
    ).map((item) =>
      known.has(JSON.stringify(item)) ? item : shift(item, edits)
    )
    // The bounded console may have run out of space, or a diagnostic
    // may straddle a command boundary. Do not guess which error to keep.
    if (
      prefix.filter(isError).length !== (record.errors ?? 0) ||
      all.filter(isError).length !== errors
    ) {
      this.stats.blocker = "diagnostics"
      return null
    }
    this.#comparison = undefined
    this.#checking = {
      entries: kept,
      first: page.number + 1,
      closing: previous.index.closingWrites,
    }
    if (id !== undefined && engine.runner.info(id))
      this.kept = new KeptCheckpoints(engine, entry, old, kept, decision)
    this.stats.stops++
    this.stats.last = { after: page.number, onto, kept: kept.length, errors }
    pages.keep(
      kept.map((p) => ({ event: p.page, lines: move(p.lines, edits) }))
    )
    return distinct(all).slice(0, limit)
  }

  finish(engine: Engine, count: number, fatal: boolean) {
    this.kept = undefined
    this.#comparison = undefined
    const exit = this.#exit
    if (this.#checking) {
      const { entries, first, closing } = this.#checking
      if (
        fatal ||
        count !== first - 1 + entries.length ||
        !sameWrites(closing, exit?.writes ?? [])
      )
        this.stats.differences++
    }
    this.#checking = undefined
    if (!fatal) this.#lines.length = count
    if (
      fatal ||
      !exit?.tail?.close ||
      this.#prefix.length !== count ||
      engine.lua.state.refused
    )
      return
    // A checkpoint before this edit still names the former unread suffix.
    // Its position has not moved. Bind that position to the run just finished.
    const entries = this.#prefix.map((p) => {
      if (
        p.openStack.every(
          ([path, , , file]) => engine.runner.sources.get(path) === file
        )
      )
        return p
      const openStack = p.openStack.map(([path, line]) => {
        const file = engine.runner.sources.get(path)!
        return [path, line, file.starts.length - line, file] as const
      })
      return { ...p, openStack }
    })
    this.#prefix = entries.slice()
    const index = new OnlineStopIndex(
      entries,
      exit.writes ?? [],
      exit,
      engine.runner.sources
    )
    this.#complete = {
      index,
      candidates: new Candidates(entries),
      entries,
      output: engine.output,
      draft: engine.isDrafting,
    }
  }
}
const isError = ({ severity }: Diagnostic) => severity === "error"
