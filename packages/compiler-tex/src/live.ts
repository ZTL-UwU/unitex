import type { Diagnostic } from "@unitex/compiler-api"
import { changedWrites, sameInput } from "./comparison.ts"
import { readLog } from "./diagnostics.ts"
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
import { editsBetween, type Edit } from "./plan.ts"
import type { LineRange, StepOutcome } from "./runner.ts"
import type { PageEvent, StepResult, WriteEvent } from "./types.ts"

interface Entry extends IndexedPage {
  readonly lua: string
  readonly lines: ReadonlyMap<string, LineRange>
  readonly printed: number
}

interface Complete {
  index: OnlineStopIndex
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

function passed(entries: readonly Entry[], edits: Edit[]) {
  let first = 0
  for (const { path, oldEnd } of edits) {
    const at = entries.findIndex(
      (p) => (p.lines.get(path)?.maxLine ?? 0) >= oldEnd
    )
    if (at < 0) return Infinity
    first = Math.max(first, at + 1)
  }
  return first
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

function messages(
  output: string,
  files: Iterable<string>,
  edits: Edit[]
): Diagnostic[] {
  return readLog(output, files).map((item) => {
    const { file, range } = item
    if (file?.in !== "project" || !range) return item
    const edit = edits.find((e) => e.path === folder + file.path)
    if (!edit || range.line < edit.oldEnd) return item
    const by = edit.end - edit.oldEnd
    return {
      ...item,
      range: {
        ...range,
        line: range.line + by,
        ...(range.endLine && { endLine: range.endLine + by }),
      },
    }
  })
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
    JSON.stringify([a.links, a.destinations]) ===
      JSON.stringify([b.links, b.destinations]) &&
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
  /** One-based, zero if the changed paragraph is not known. */
  focus = 0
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
    const edit = edits?.[0]
    this.focus = 0
    if (edit && previous) {
      this.focus =
        1 +
        previous.entries.findIndex((p) => {
          const range = p.lines.get(edit.path)
          return (
            range && range.minLine <= edit.first && edit.first <= range.maxLine
          )
        })
    }
    runner.watchParagraph(edit?.path, edit?.first)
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
      earliest: passed(previous.entries, edits),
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
      openStack: inputStackOf(engine.runner.inputState(id)!),
      lines: out.pageLines ?? new Map(),
      lua: engine.lua.state.digest,
      printed: engine.output.length,
    }
    this.#prefix.push(entry)
    const comparison = this.#comparison
    if (!comparison || result.reason === "end") return null
    const { check, previous, edits, earliest } = comparison
    const { entries } = previous
    const eligible =
      engine.isDrafting === previous.draft &&
      edits.every((e) => engine.runner.hasDelivered(e.path, e.end))
    let blocker =
      engine.isDrafting !== previous.draft
        ? "output mode"
        : !eligible
          ? "before-edit"
          : !Number.isFinite(earliest)
            ? "unseen source"
            : "input"
    let match = false
    if (eligible) {
      for (
        let i = Math.max(comparison.onto, earliest - 1);
        i < entries.length - 1;
        i++
      ) {
        const p = entries[i]!
        if (!sameInput(p.openStack, entry.openStack)) continue
        if (p.lua !== entry.lua) {
          blocker = "Lua"
          continue
        }
        blocker = "boundary"
        if (
          p.record.boundary?.lo === record.boundary?.lo &&
          p.record.boundary?.hi === record.boundary?.hi
        ) {
          comparison.onto = i + 1
          match = true
          break
        }
      }
    }
    const { onto } = comparison
    const decision = check.observePage(
      page.number,
      page,
      record,
      entry.openStack,
      match,
      onto
    )
    this.stats.blocker =
      decision.blocker === "before-edit" ? blocker : decision.blocker
    if (!decision.stop) return null

    const old = entries[onto - 1]!
    const kept = entries.slice(onto)
    const suffixErrors =
      (previous.index.tail?.close?.errors ?? 0) - (old.record.errors ?? 0)
    const errors = (record.errors ?? 0) + suffixErrors
    const project = [...files]
    const prefix = readLog(engine.output, project)
    const suffix = messages(previous.output.slice(old.printed), project, edits)
    // The bounded console may have run out of space, or a diagnostic
    // may straddle a command boundary. Do not guess which error to keep.
    if (
      prefix.filter(isError).length !== (record.errors ?? 0) ||
      suffix.filter(isError).length !== suffixErrors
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
    return [...prefix, ...suffix].slice(0, 500)
  }

  finish(engine: Engine, count: number, fatal: boolean) {
    this.kept = undefined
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
      entries,
      output: engine.output,
      draft: engine.isDrafting,
    }
  }
}
const isError = ({ severity }: Diagnostic) => severity === "error"
