import type {
  FileId,
  HistoryPart,
  OperationResult,
  Project,
  ProjectPath,
} from "@unitex/project-model"
import { pathClashKey } from "@unitex/project-model"

import { blocksOf, chain, follow } from "./align.ts"
import type { TextChange } from "./changes.ts"
import {
  comparePair,
  diffProject,
  isSameFile,
  type FileDiff,
  type OwnChange,
} from "./diff.ts"
import { Past, type FileThen, type Window } from "./past.ts"
import {
  pathsOf,
  readingOrder,
  referencesOf,
  type References,
} from "./places.ts"
import type {
  Author,
  Change,
  Comparison,
  DeletedPassage,
  FileComparison,
  KnownFile,
  MissingFile,
  Moment,
  Place,
  ProjectHistory,
  RestoreResult,
  RestoreStep,
  RevertResult,
  SearchResult,
  Sitting,
  Wording,
} from "./types.ts"
import {
  joinsOthers,
  Places,
  shortest,
  together,
  undoOne,
  type TextEdit,
  type Today,
  type Undoing,
} from "./undo.ts"
import {
  lastUntil,
  sharedBlocks,
  Side,
  sideAt,
  type Source,
  type Weave,
} from "./weave.ts"
import { passageOf, wordingOf, type Passage } from "./wordings.ts"
import {
  countWords,
  FEW_WORDS,
  hasWords,
  onOneLine,
  ownCopy,
  wordsOf,
} from "./words.ts"

/** Without an edit by anyone for this long, a sitting is over. */
const BREAK_MS = 30 * 60_000
/** Comparisons that are kept, for screens that ask again. */
const KEPT_COMPARISONS = 4

/** How much these count as, in words, when a sitting gets its name. */
const ownSizes = {
  "new-file": 10,
  "deleted-file": 4,
  renamed: 12,
  picture: 20,
} satisfies Record<OwnChange["kind"], number>

/**
 * Makes the history of a project from what storage kept. Storage also says from
 * which moment on it is complete, and 0 if it always was.
 */
export function openHistory(
  parts: readonly HistoryPart[],
  { completeSince = 0 }: { completeSince?: Moment } = {}
): ProjectHistory {
  const history = new History(completeSince)
  history.add(parts)
  return history
}

/** The windows of a sitting. */
interface Span {
  from: Moment
  to: Moment
  start: number
  end: number
  users: Author[]
}

/** What is kept of a sitting. Its texts would take too much memory. */
interface Happened {
  sitting: Sitting
  changes: SmallChange[]
}
interface SmallChange {
  file: FileId
  path: ProjectPath
  id: string
  kind: Change["kind"]
  authors: Author[]
  end: number
  added: string
  gone: Gone[]
}

/** Longer text that went, by its place in the text before the sitting. */
interface Gone {
  start: number
  end: number
  text: string
  replaced: boolean
}

class History implements ProjectHistory {
  private readonly past = new Past()
  private spans: Span[] = []
  private readonly happened = new Map<string, Happened>()
  private comparisons: Comparison[] = []
  /** What the changes stand for, which screens need not know. */
  private readonly details = new WeakMap<Comparison, FileDiff[]>()
  private readonly references = new WeakMap<
    Weave,
    Map<Moment | null, References>
  >()
  /** What is worked out once until something is added. */
  private kept = new Map<string, unknown>()

  /** Until this moment, everything between two windows was folded. */
  private readonly foldedUntil: Moment

  constructor(foldedUntil: Moment) {
    this.foldedUntil = foldedUntil
  }

  get latest(): Moment {
    return this.past.latest
  }

  get earliest(): Moment {
    return this.past.windows[0]?.seq ?? 0
  }

  get completeSince(): { moment: Moment; at: number } | null {
    const { seq, end } =
      this.past.windows.findLast(({ seq }) => seq <= this.foldedUntil) ?? {}
    return seq && end ? { moment: seq, at: end } : null
  }

  add(parts: readonly HistoryPart[]): void {
    const changed = this.past.add(parts)
    if (changed === null) return
    this.spans = findSpans(this.past.windows, this.foldedUntil)
    for (const [key, { sitting }] of this.happened) {
      if (sitting.to >= changed) this.happened.delete(key)
    }
    this.kept.clear()
    this.comparisons = []
  }

  private once<T>(key: string, make: () => T): T {
    if (!this.kept.has(key)) this.kept.set(key, make())
    return this.kept.get(key) as T
  }

  // ---- Sittings ----

  /** The sitting that this moment is in or ends. */
  private spanOf(moment: Moment): number {
    let low = 0
    let high = this.spans.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.spans[middle]!.to < moment) low = middle + 1
      else high = middle
    }
    return low
  }

  private readonly sittingOf = ({ seq }: Source) => this.spanOf(seq)

  sittings(): readonly Sitting[] {
    return this.once("sittings", () =>
      this.everything().map(({ sitting }) => sitting)
    )
  }

  private everything(): Happened[] {
    return this.once("everything", () => {
      const order = this.orderNow()
      return this.spans.map((span) => {
        const key = `${span.from}/${span.to}`
        let happened = this.happened.get(key)
        if (!happened) this.happened.set(key, (happened = this.look(span)))
        // Files can have changed places since it was worked out.
        const { sitting, changes } = happened
        const files = sitting.files.toSorted(
          (x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0)
        )
        return { sitting: { ...sitting, files }, changes }
      })
    })
  }

  /** The files to look at for each sitting, by its end. */
  private touched(): Map<Moment, Set<FileId>> {
    return this.once("touched", () => {
      const touched = new Map<Moment, Set<FileId>>()
      const add = (moment: Moment, id: FileId) => {
        const span = this.spans[this.spanOf(moment)]
        if (!span) return
        const files = touched.get(span.to)
        if (files) files.add(id)
        else touched.set(span.to, new Set([id]))
      }
      const seen = new Set<unknown>()
      for (const moment of this.past.structureMoments) {
        const before = this.past.filesAt(this.past.momentAt(moment - 1)).files
        const { files } = this.past.filesAt(moment)
        for (const id of new Set([...before.keys(), ...files.keys()])) {
          const file = files.get(id) ?? null
          if (!isSameFile(before.get(id) ?? null, file)) add(moment, id)
          if (!file?.text || seen.has(file.text)) continue
          seen.add(file.text)
          for (const at of this.past.weave(file.text).moments) add(at, id)
        }
      }
      return touched
    })
  }

  private look({ from, to, start, end, users }: Span): Happened {
    const only = this.touched().get(to) ?? new Set()
    const byAuthor = new Map<Author, number>()
    const byPlace = new Map<string, { place: Place; size: number }>()
    const count = (place: Place, authors: readonly Author[], size: number) => {
      const key = JSON.stringify(place)
      const same = byPlace.get(key)
      if (same) same.size += size
      else byPlace.set(key, { place, size })
      for (const author of authors) {
        const sum = byAuthor.get(author) ?? 0
        byAuthor.set(author, sum + size / authors.length)
      }
    }
    const files: FileId[] = []
    const changes: SmallChange[] = []
    for (const diff of diffProject(this.past, from, to, this.sittingOf, {
      only,
    })) {
      const { path, text } = (diff.now ?? diff.then)!
      const file = diff.id
      files.push(file)
      for (const { id, kind, authors, place, end } of diff.own) {
        let size: number = ownSizes[kind]
        if (kind === "new-file") {
          size += text
            ? countWords(this.past.textAt(text, to))
            : ownSizes.picture
        }
        count(place, authors, size)
        const gone: Gone[] = []
        changes.push({ file, path, id, kind, authors, end, added: "", gone })
      }
      for (const change of diff.changes) {
        const { id, kind, authors, place, added, removed, end } = change
        const size = countWords(added) + countWords(removed) + 1
        count(place, authors, kind === "reflowed" ? 1 : size)
        changes.push({
          file,
          path,
          id,
          kind,
          authors,
          end,
          added: ownCopy(added),
          gone: goneIn(diff.pair!.a.text, change),
        })
      }
    }
    const authors = [...byAuthor].sort(([, x], [, y]) => y - x)
    const places = [...byPlace.values()].sort((x, y) => y.size - x.size)
    const sitting: Sitting = {
      from,
      to,
      start,
      end,
      authors: authors.length > 0 ? authors.map(([author]) => author) : users,
      files,
      title: places[0]
        ? {
            place: places[0].place,
            others: places.length - 1,
            onlyDeleted: changes.every(
              ({ kind }) => kind === "removed" || kind === "deleted-file"
            ),
          }
        : null,
    }
    return { sitting, changes }
  }

  // ---- The order of reading ----

  private referencesAt({ path, text }: FileThen, moment: Moment): References {
    if (!text) return { files: [], folders: [] }
    const weave = this.past.weave(text)
    let known = this.references.get(weave)
    if (!known) this.references.set(weave, (known = new Map()))
    const since = lastUntil(weave.moments, moment)
    let references = known.get(since)
    if (!references) {
      references = referencesOf(path, this.past.textAt(text, moment))
      known.set(since, references)
    }
    return references
  }

  private orderAt(moment: Moment): FileId[] {
    const { files, main } = this.past.filesAt(moment)
    return readingOrder(files, main?.id ?? null, (id) =>
      this.referencesAt(files.get(id)!, moment)
    )
  }

  /** With the files that are gone, at the end. */
  private orderNow(): ReadonlyMap<FileId, number> {
    return this.once("order", () => {
      const gone = this.past.goneFiles().map(({ file }) => file.id)
      return numbered([...this.orderAt(this.latest), ...gone])
    })
  }

  files(): readonly KnownFile[] {
    return this.once("files", () => {
      const { files } = this.past.filesAt(this.latest)
      const gone = this.past.goneFiles().map(({ file }) => file)
      return [
        ...this.orderAt(this.latest).map((id) => ({
          id,
          path: files.get(id)!.path,
          exists: true,
        })),
        ...gone.map(({ id, path }) => ({ id, path, exists: false })),
      ]
    })
  }

  // ---- Comparing ----

  compare(from: Moment, to: Moment): Comparison {
    from = this.past.momentAt(from)
    to = this.past.momentAt(to)
    const known = this.comparisons.find((c) => c.from === from && c.to === to)
    if (known) return known

    const withRows = true
    const diffs = diffProject(this.past, from, to, this.sittingOf, { withRows })
    // Files that are gone stand where they were.
    const order = this.orderAt(to)
    const has = new Set(order)
    if (diffs.some(({ now }) => !now)) {
      const before = this.orderAt(from)
      for (const [i, id] of before.entries()) {
        if (has.has(id)) continue
        has.add(id)
        order.splice(i === 0 ? 0 : order.indexOf(before[i - 1]!) + 1, 0, id)
      }
    }
    const numbers = numbered(order)
    diffs.sort((x, y) => numbers.get(x.id)! - numbers.get(y.id)!)

    const today = this.todayOf(diffs)
    const files = diffs.map((diff) => this.present(diffs, diff, today))
    const comparison: Comparison = { from, to, files }
    this.details.set(comparison, diffs)
    this.comparisons.unshift(comparison)
    this.comparisons.length = Math.min(
      this.comparisons.length,
      KEPT_COMPARISONS
    )
    return comparison
  }

  private present(
    diffs: readonly FileDiff[],
    diff: FileDiff,
    today: (id: FileId) => Today | null
  ): FileComparison {
    const { id, then, now, rows } = diff
    const { files, main } = this.past.filesAt(this.latest)
    const own = diff.own.map((change): Change => ({
      ...change,
      file: id,
      added: "",
      removed: "",
      twin: null,
      was: change.kind === "renamed" ? then!.path : null,
      revert: stateOfOwn(change.kind, diff, [...files.values()], main, () => {
        const { text } = files.get(id)!
        return text && this.past.textAt(text, this.latest)
      }),
    }))
    const inText = diff.changes.map((change): Change => {
      const { kind, authors, start, end, place, added, removed, twin } = change
      const shown = {
        id: change.id,
        file: id,
        kind,
        authors,
        start,
        end,
        place,
        added,
        removed,
        twin,
        was: null,
      }
      return withLater(
        shown,
        "revert",
        () => undoText(diffs, change, today).state
      )
    })
    return {
      id,
      path: (now ?? then)!.path,
      was: then && now && then.path !== now.path ? then.path : null,
      status: !then ? "new" : now ? "changed" : "deleted",
      rows,
      before: then?.blob ?? null,
      after: now?.blob ?? null,
      changes: [...own, ...inText],
    }
  }

  /**
   * Finds both texts of a comparison in the latest one, or in that of a project
   * which can be ahead of it. Null if the file is gone.
   */
  private todayOf(
    diffs: readonly FileDiff[],
    project?: Project
  ): (id: FileId) => Today | null {
    const known = new Map<FileId, Today | null>()
    const find = (id: FileId): Today | null => {
      const { pair, edits = [] } = diffs.find((diff) => diff.id === id) ?? {}
      const file = this.past.filesAt(this.latest).files.get(id)
      const now = file?.text
      const latest = now
        ? sideAt(this.past.weave(now).runs, this.latest)
        : new Side([], [])
      const text = project ? project.textOf(id) : now && latest.text
      const path = project ? project.file(id)?.path : file?.path
      if (!pair || !path || typeof text !== "string") return null
      const { length } = latest.text
      const later = blocksOf(follow(latest.text, text), length)
      const { a, b } = pair
      const after = chain(sharedBlocks(b, latest), later)
      const placesFrom = (isSure: boolean) => {
        const blocks = chain(blocksOf(edits, a.text.length), after)
        return new Places(follow(a.text, text, blocks, isSure))
      }
      let before: Places | null = null
      let surelyBefore: Places | null = null
      return {
        path,
        text,
        after: new Places(follow(b.text, text, after, true)),
        // Often nobody asks. What counts as the same here is what the
        // comparison says, which can be another line break than the first one.
        get before() {
          return (before ??= placesFrom(false))
        },
        get surelyBefore() {
          return (surelyBefore ??= placesFrom(true))
        },
      }
    }
    return (id) => {
      if (!known.has(id)) known.set(id, find(id))
      return known.get(id)!
    }
  }

  private detailsOf(comparison: Comparison): FileDiff[] {
    const { from, to } = comparison
    return (
      this.details.get(comparison) ?? this.details.get(this.compare(from, to))!
    )
  }

  projectAt(moment: Moment): Project {
    return this.past.projectAt(moment)
  }

  // ---- What is gone ----

  deletedPassages(): readonly DeletedPassage[] {
    return this.once("passages", () => {
      const isThere = this.searchToday()
      const { files } = this.past.filesAt(this.latest)
      const found = new Map<string, DeletedPassage>()
      const changeIn = (from: Moment, file: FileId, gone: Gone) => () => {
        const diffs = this.detailsOf(this.compare(from, this.latest))
        const changes = diffs.find(({ id }) => id === file)?.changes ?? []
        const sizes = changes.map(({ edits }) =>
          edits.reduce((sum, { a0, a1 }) => {
            const size = Math.min(a1, gone.end) - Math.max(a0, gone.start)
            return sum + Math.max(0, size)
          }, 0)
        )
        const best = sizes.indexOf(Math.max(0, ...sizes))
        return changes[best]?.id ?? ""
      }
      for (const { sitting, changes } of this.everything().toReversed()) {
        for (const [i, { file, authors, end, gone }] of changes.entries()) {
          const path = files.get(file)?.path
          // All text of a file that is gone comes back with it.
          if (path === undefined) continue
          for (const each of gone) {
            const { text, start, replaced } = each
            const key = `${file} ${text}`
            if (found.has(key) || isThere(text)) continue
            const passage = {
              id: `${file}:${sitting.to}:${i}:${start}`,
              file,
              path,
              text,
              sitting: sitting.to,
              at: end,
              author: authors[0] ?? null,
              wholeFile: false,
              replaced,
            }
            found.set(
              key,
              withLater(passage, "change", changeIn(sitting.from, file, each))
            )
          }
        }
      }
      for (const { file, last, gone } of this.past.goneFiles()) {
        const text = file.text && this.past.textAt(file.text, last)
        const span = this.spans[this.spanOf(gone)]
        if (!text || !hasWords(text) || !span) continue
        const event = this.past.eventsOf(file.id, last, gone).at(-1)
        const { user, end } = event?.source ?? this.past.sourceAt(gone)
        const id = `${file.id}:deleted-file`
        found.set(id, {
          id,
          file: file.id,
          path: file.path,
          text,
          sitting: span.to,
          change: id,
          at: end,
          author: user,
          wholeFile: true,
          replaced: false,
        })
      }
      return [...found.values()].sort((x, y) => y.at - x.at)
    })
  }

  /** Tells quickly whether some words are anywhere in the project. */
  private searchToday(): (text: string) => boolean {
    const { files } = this.past.filesAt(this.latest)
    const texts: string[] = []
    const starts = new Set<string>()
    for (const { text } of files.values()) {
      if (!text) continue
      const words = wordsOf(this.past.textAt(text, this.latest))
      texts.push(` ${words.join(" ")} `)
      for (let i = 0; i + FEW_WORDS <= words.length; i++) {
        starts.add(words.slice(i, i + FEW_WORDS).join(" "))
      }
    }
    return (text) => {
      const words = wordsOf(text)
      if (!starts.has(words.slice(0, FEW_WORDS).join(" "))) {
        return false
      }
      const wanted = ` ${words.join(" ")} `
      return texts.some((text) => text.includes(wanted))
    }
  }

  search(query: string): SearchResult {
    const wanted = onOneLine(query).toLowerCase()
    const result: SearchResult = { deleted: [], added: [], sittings: [] }
    if (!wanted) return result
    const has = (text: string) => onOneLine(text).toLowerCase().includes(wanted)
    result.deleted = this.deletedPassages().filter(({ text }) => has(text))
    for (const { sitting, changes } of this.everything().toReversed()) {
      if (sitting.title && has(nameOf(sitting.title.place))) {
        result.sittings.push(sitting.to)
      }
      for (const change of changes) {
        const text =
          change.kind === "new-file"
            ? this.lineIn(change.file, sitting.to, has)
            : has(change.added) && change.added
        if (!text) continue
        result.added.push({
          sitting: sitting.to,
          change: change.id,
          at: change.end,
          authors: change.authors,
          file: change.file,
          path: change.path,
          text,
        })
      }
    }
    return result
  }

  /** The first line that fits, or the paragraph if it goes over several. */
  private lineIn(
    id: FileId,
    moment: Moment,
    fits: (text: string) => boolean
  ): string | null {
    const { text } = this.past.filesAt(moment).files.get(id) ?? {}
    if (!text) return null
    const all = this.past.textAt(text, moment)
    if (!fits(all)) return null
    const paragraph = all.split(/\n\s*\n/).find(fits) ?? all
    return onOneLine(paragraph.split("\n").find(fits) ?? paragraph)
  }

  // ---- Wordings ----

  wordings(comparison: Comparison, change: string): Wording[] {
    for (const { id, pair, changes } of this.detailsOf(comparison)) {
      const found = changes.find((each) => each.id === change)
      if (!found || !pair) continue
      const { edits } = found
      const first = edits[0]!
      const last = edits.at(-1)!
      const passage = passageOf(
        pair,
        linesAround(pair.b.text, first.b0, last.b1),
        linesAround(pair.a.text, first.a0, last.a1)
      )
      return this.wordingsIn(id, passage)
    }
    return []
  }

  wordingsAt(file: FileId, offset: number): Wording[] {
    const { text } = this.past.filesAt(this.latest).files.get(file) ?? {}
    if (!text) return []
    const { pair } = comparePair(
      this.past,
      text,
      text,
      this.latest,
      this.latest
    )
    const now = pair.b.text
    let start = 0
    let end = now.length
    for (const gap of now.matchAll(/\n[^\S\n]*\n\s*/g)) {
      if (gap.index >= offset) {
        end = gap.index
        break
      }
      start = gap.index + gap[0].length
    }
    return this.wordingsIn(file, passageOf(pair, [start, end]))
  }

  private wordingsIn(file: FileId, passage: Passage): Wording[] {
    const touched = new Set<number>()
    for (const { from, to } of passage) {
      touched.add(this.spanOf(from))
      if (to < Infinity) touched.add(this.spanOf(to))
    }
    const wordings: Wording[] = []
    const oldest = Math.min(...touched)
    for (const index of [...touched].sort((x, y) => y - x)) {
      const span = this.spans[index]
      if (!span) continue
      const { from, to } = span
      const found = wordingOf(passage, from, to, this.past.sourceAt(to))
      if (!found) continue
      const { pieces, authors, at, isOther, isNew } = found
      const isFirst = index === oldest && isNew
      if (!isOther && !isFirst) continue
      wordings.push(
        withLater({ sitting: to, at, authors, pieces, isFirst }, "change", () =>
          this.changeOf(passage, file, from, to)
        )
      )
    }
    return wordings
  }

  /** The change between these moments that touched this passage. */
  private changeOf(
    passage: Passage,
    file: FileId,
    from: Moment,
    to: Moment
  ): string | null {
    const diffs = this.detailsOf(this.compare(from, to))
    const diff = diffs.find(({ id }) => id === file)
    if (!diff) return null
    const isIn = (client: number, start: number, end: number) =>
      passage.some(
        (run) =>
          run.client === client &&
          run.clock < end &&
          start < run.clock + run.text.length
      )
    const found = diff.changes.find(({ edits }) =>
      edits.some(({ a0, a1, b0, b1 }) =>
        [...diff.pair!.a.runsIn(a0, a1), ...diff.pair!.b.runsIn(b0, b1)].some(
          ({ run, from, to }) =>
            isIn(run.client, run.clock + from, run.clock + to)
        )
      )
    )
    return found?.id ?? diff.own[0]?.id ?? null
  }

  // ---- Bringing back ----

  revert(
    project: Project,
    comparison: Comparison,
    change: string
  ): RevertResult {
    const diffs = this.detailsOf(comparison)
    // Someone's later app has changed what the document means.
    if (project.view.problems.some(({ type }) => type === "meta")) {
      return { ok: false, reason: "changed-since" }
    }
    for (const diff of diffs) {
      const own = diff.own.find(({ id }) => id === change)
      if (own) return this.revertOwn(project, comparison.from, diff, own.kind)
      const found = diff.changes.find(({ id }) => id === change)
      if (found) return this.revertText(project, diffs, found)
    }
    return { ok: false, reason: "gone" }
  }

  private revertOwn(
    project: Project,
    from: Moment,
    diff: FileDiff,
    kind: OwnChange["kind"]
  ): RevertResult {
    const { files, main } = project.view
    const state = stateOfOwn(kind, diff, files, main, () =>
      project.textOf(diff.id)
    )
    if (state !== "possible") return { ok: false, reason: state }
    const { ok } =
      kind === "new-file"
        ? project.deleteFile(diff.id)
        : kind === "renamed"
          ? project.renameFile(diff.id, diff.then!.path)
          : kind === "picture" && diff.then!.blob && diff.now!.blob
            ? project.replaceContent(diff.id, diff.then!.blob)
            : this.bringBack(project, from, new Set([diff.id]), false)
    return ok ? { ok } : { ok, reason: "changed-since" }
  }

  private revertText(
    project: Project,
    diffs: readonly FileDiff[],
    change: TextChange
  ): RevertResult {
    const today = this.todayOf(diffs, project)
    const { state, edits } = undoText(diffs, change, today)
    if (state !== "possible") return { ok: false, reason: state }
    project.doc.transact(() => {
      for (const [id, own] of edits) {
        const file = project.file(id)
        if (file?.kind !== "text") continue
        // From the end, so that places before it stay the same.
        for (const { at, remove, insert } of own.toReversed()) {
          if (remove > 0) file.text.delete(at, remove)
          if (insert) file.text.insert(at, insert)
        }
      }
    }, project)
    return { ok: true }
  }

  restorePlan(moment: Moment): RestoreStep[] {
    const filesNow = [...this.past.filesAt(this.latest).files.values()]
    return this.compare(moment, this.latest).files.map((file) => {
      const { id, path, was, status, changes } = file
      const then = this.past.filesAt(this.past.momentAt(moment)).files.get(id)
      const now = this.past.filesAt(this.latest).files.get(id)
      const wordsIn = (file: FileThen | undefined, at: Moment) =>
        file?.text ? countWords(this.past.textAt(file.text, at)) : 0
      const sum = (key: "added" | "removed") =>
        changes.reduce((words, change) => words + countWords(change[key]), 0)
      return {
        file: id,
        path,
        effect:
          status === "new"
            ? "goes-away"
            : status === "deleted"
              ? "comes-back"
              : "changes",
        willBe: was,
        inTheWay:
          then && then.path !== now?.path
            ? clashesAt(then.path, id, filesNow)
            : [],
        picture: status === "changed" && file.before?.hash !== file.after?.hash,
        wordsBack:
          status === "deleted" ? wordsIn(then, moment) : sum("removed"),
        wordsGone: status === "new" ? wordsIn(now, this.latest) : sum("added"),
      }
    })
  }

  missingAfter(moment: Moment, files: ReadonlySet<FileId>): MissingFile[] {
    const then = this.past.filesAt(moment)
    const now = this.past.filesAt(this.latest)
    /** The project as it would be if these files went back. */
    const mixed = (back: ReadonlySet<FileId>) => {
      const all = new Map<FileId, { file: FileThen; at: Moment }>()
      for (const [id, file] of now.files) {
        if (!back.has(id)) all.set(id, { file, at: this.latest })
      }
      for (const id of back) {
        const file = then.files.get(id)
        if (file) all.set(id, { file, at: moment })
      }
      const paths = new Set(Array.from(all.values(), ({ file }) => file.path))
      const folders = Array.from(all.values(), ({ file, at }) =>
        this.referencesAt(file, at)
      ).flatMap((references) => references.folders)
      /** Of one file, the paths asked for in vain, best first. */
      const missing = (id: FileId): string[][] => {
        const own = all.get(id)
        if (!own) return []
        const { path } = own.file
        const main = (now.main ?? then.main)?.path ?? ""
        return this.referencesAt(own.file, own.at)
          .files.map((reference) => pathsOf(reference, path, main, folders))
          .filter((wanted) => !wanted.some((path) => paths.has(path as never)))
      }
      return { all, missing }
    }

    const after = mixed(files)
    const found: MissingFile[] = []
    for (const [id, { file }] of after.all) {
      const seen = new Set<string>()
      for (const wanted of after.missing(id)) {
        const once = wanted.find((path) => this.everyPath().has(path))
        if (once === undefined || seen.has(once)) continue
        seen.add(once)
        const owners = this.everyPath().get(once)!
        const isMended = (fix: readonly FileId[]) =>
          !mixed(new Set([...files, ...fix]))
            .missing(id)
            .some((paths) => paths.includes(once))
        const lost = [...owners].reverse()
        const fixes = [...lost.map((owner) => [owner]), [id]]
        fixes.push(...lost.map((owner) => [id, owner]))
        const fix = fixes.find(
          (ids) => ids.every((id) => !files.has(id)) && isMended(ids)
        )
        const owner = fix?.find((each) => each !== id) ?? lost[0]!
        found.push({
          by: file.path,
          path: once as ProjectPath,
          now: after.all.get(owner)?.file.path ?? null,
          fix: fix ?? [],
        })
      }
    }
    return found
  }

  /** Every path that a file ever had, and which files had it. */
  private everyPath(): ReadonlyMap<string, ReadonlySet<FileId>> {
    return this.once("paths", () => {
      const all = new Map<string, Set<FileId>>()
      for (const moment of this.past.structureMoments) {
        for (const { id, path } of this.past.filesAt(moment).files.values()) {
          const owners = all.get(path)
          if (owners) owners.add(id)
          else all.set(path, new Set([id]))
        }
      }
      return all
    })
  }

  restore(
    project: Project,
    moment: Moment,
    files: ReadonlySet<FileId>
  ): RestoreResult {
    const isAll = this.restorePlan(moment).every(({ file }) => files.has(file))
    const main = this.lostMain(project, moment, files, isAll)
    if (main) {
      return { ok: false, problem: { type: "no-main" }, inTheWay: main }
    }
    const back = isAll ? new Set([...files, ...this.givingWay(moment)]) : files
    const result = this.bringBack(project, moment, back, isAll)
    if (result.ok) return result
    const { problem } = result
    const inTheWay =
      problem.type === "clash" ? project.fileAt(problem.existing) : null
    return { ...result, inTheWay: inTheWay?.id ?? null }
  }

  /**
   * The main file, if it would go away and none could take over. All of a time
   * without a main file can come back, because that is what it was like.
   */
  private lostMain(
    project: Project,
    moment: Moment,
    files: ReadonlySet<FileId>,
    isAll: boolean
  ): FileId | null {
    const { main } = project.view
    const then = this.past.filesAt(this.past.momentAt(moment))
    if (!main || !files.has(main.id) || then.files.has(main.id)) return null
    if (!then.main) return isAll ? null : main.id
    const { id } = then.main
    return files.has(id) || project.file(id) ? null : main.id
  }

  /**
   * Files that are only shown at another path than then, because one of two with
   * the same name has to give way. That is no change, so the plan has no step
   * for them.
   */
  private givingWay(moment: Moment): FileId[] {
    const then = this.past.filesAt(this.past.momentAt(moment)).files
    return Array.from(this.past.filesAt(this.latest).files.values())
      .filter(({ id, path }) => (then.get(id)?.path ?? path) !== path)
      .map(({ id }) => id)
  }

  private bringBack(
    project: Project,
    moment: Moment,
    files: ReadonlySet<FileId>,
    settings: boolean
  ): OperationResult {
    const then = this.projectAt(moment)
    const result = project.restoreFrom(then, { files, settings })
    then.close()
    then.doc.destroy()
    return result
  }
}

const numbered = (ids: readonly FileId[]): ReadonlyMap<FileId, number> =>
  new Map(ids.map((id, i) => [id, i]))

/**
 * Adds what takes time to find, when screens show only a few of many. So it is
 * looked for when someone asks.
 */
function withLater<T extends object, K extends string, V>(
  value: T,
  key: K,
  find: () => V
): T & Record<K, V> {
  let found: { value: V } | null = null
  return Object.defineProperty(value, key, {
    enumerable: true,
    get: () => (found ??= { value: find() }).value,
  }) as T & Record<K, V>
}

const nameOf = (place: Place) =>
  place.type === "heading" ? place.text : place.path

/** What was folded is a sitting for each of its windows. */
function findSpans(windows: readonly Window[], foldedUntil: Moment): Span[] {
  // A viewer may not know when anything was.
  if (windows.every(({ end }) => end === 0)) return []
  const spans: Span[] = []
  let from: Moment = 0
  let last: Span | null = null
  for (const window of windows) {
    const { seq, start, end, users } = window
    if (!last || start - last.end >= BREAK_MS) {
      last = { from, to: seq, start, end, users: [...users] }
      spans.push(last)
    } else {
      last.to = seq
      last.start = Math.min(last.start, start)
      last.end = Math.max(last.end, end)
      last.users = [...new Set([...last.users, ...users])]
    }
    if (seq <= foldedUntil) last = null
    from = seq
  }
  return spans
}

/** The longer stretches of text that a change removed. */
function goneIn(text: string, { kind, edits }: TextChange): Gone[] {
  if (kind === "moved-away" || kind === "reflowed") return []
  const found: Gone[] = []
  let last: Gone | null = null
  for (const { a0, a1, b0, b1 } of edits) {
    if (a0 === a1) continue
    const replaced = b1 > b0
    if (last && !hasWords(text.slice(last.end, a0))) {
      last.end = a1
      last.replaced ||= replaced
    } else found.push((last = { start: a0, end: a1, text: "", replaced }))
  }
  return found.flatMap((each) => {
    const gone = text.slice(each.start, each.end)
    return countWords(gone) < FEW_WORDS
      ? []
      : [{ ...each, text: ownCopy(gone.trim()) }]
  })
}

function linesAround(
  text: string,
  start: number,
  end: number
): [start: number, end: number] {
  // The line break at the end does not begin another line.
  if (end > start && text[end - 1] === "\n") end--
  const lineEnd = text.indexOf("\n", end)
  return [
    start === 0 ? 0 : text.lastIndexOf("\n", start - 1) + 1,
    lineEnd < 0 ? text.length : lineEnd,
  ]
}

type AnyFile = Pick<FileThen, "id" | "path" | "kind"> & {
  blob?: FileThen["blob"]
}

/** The files that cannot be there together with this one at this path. */
function clashesAt(
  path: ProjectPath,
  id: FileId,
  files: readonly AnyFile[]
): FileId[] {
  const key = pathClashKey(path)
  return files.flatMap((file) => {
    const other = pathClashKey(file.path)
    const isClash =
      other === key ||
      other.startsWith(`${key}/`) ||
      key.startsWith(`${other}/`)
    return isClash && file.id !== id ? [file.id] : []
  })
}

/** Whether what happened to a file as a whole can be taken back today. */
function stateOfOwn(
  kind: OwnChange["kind"],
  { id, then, now, text }: FileDiff,
  files: readonly AnyFile[],
  main: AnyFile | null,
  textToday: () => string | null
): Change["revert"] {
  const today = files.find((file) => file.id === id)
  const isFree = () => clashesAt(then!.path, id, files).length === 0
  if (kind === "deleted-file") {
    return today ? "done" : isFree() ? "possible" : "changed-since"
  }
  if (!today) return kind === "new-file" ? "gone" : "file-gone"
  if (kind === "renamed") {
    if (today.path === then!.path) return "done"
    return today.path === now!.path && isFree() ? "possible" : "changed-since"
  }
  const isLike = (file: FileThen) =>
    today.kind === file.kind && today.blob?.hash === file.blob?.hash
  if (kind === "picture" && isLike(then!)) return "done"
  if (!isLike(now!) || (text !== null && text !== textToday())) {
    return "changed-since"
  }
  // Without its main file a project builds nothing. Someone has to choose
  // another one first.
  if (kind === "new-file" && main?.id === id) return "changed-since"
  // Other than a new picture, this takes the whole file back, with its name.
  const path =
    kind === "new-file"
      ? now!.path
      : then!.kind === now!.kind
        ? today.path
        : then!.path
  return today.path === path ? "possible" : "changed-since"
}

/** Whether a move is known, and no text of it is where it went. */
function isGoneWhereMoved(
  diffs: readonly FileDiff[],
  change: TextChange,
  today: (id: FileId) => Today | null
): boolean {
  if (change.twin === null) return false
  for (const { id, changes } of diffs) {
    const end = changes.find(
      (each) =>
        each.kind === "moved-here" &&
        (each === change || each.id === change.twin)
    )
    if (!end) continue
    const places = today(id)?.after
    return !end.edits.some(({ b0, b1 }) => places?.within(b0, b1))
  }
  return false
}

/** Whether the text to insert is there already, apart from spaces. */
function isBeside(text: string, { at, insert }: TextEdit): boolean {
  const wanted = insert.trim()
  const room = 2 * insert.length + 10
  return (
    wanted !== "" &&
    (text
      .slice(Math.max(0, at - room), at)
      .trimEnd()
      .endsWith(wanted) ||
      text
        .slice(at, at + room)
        .trimStart()
        .startsWith(wanted))
  )
}

/** What takes back a change and its twin, as edits in today's texts. */
function undoText(
  diffs: readonly FileDiff[],
  change: TextChange,
  today: (id: FileId) => Today | null
): { state: Change["revert"]; edits: Map<FileId, TextEdit[]> } {
  const states: Change["revert"][] = []
  /** For the end of a move where the text is now. */
  const statesHere: Change["revert"][] = []
  let isWhole = true
  const all = new Map<FileId, TextEdit[]>()
  const isMoveGone = isGoneWhereMoved(diffs, change, today)
  for (const { id, then, now, pair, changes } of diffs) {
    const own = changes.filter(
      (each) => each === change || each.id === change.twin
    )
    if (own.length === 0) continue
    const file = today(id)
    if (!file || !pair || !then || !now) {
      return { state: "file-gone", edits: all }
    }
    const edits: Undoing[] = []
    if (file.text === pair.a.text) {
      // All of it is as before, however that came about.
      states.push("done")
      continue
    }
    for (const { kind, edits: stretches } of own) {
      const isHere = change.twin !== null && kind === "moved-here"
      for (const from of stretches) {
        const undo = undoOne(from, pair.a.text, pair.b.text, file)
        let { state } = undo
        if (undo.state === "possible") {
          // Whoever took a move back from its other end put the text here.
          if (isMoveGone && isBeside(file.text, undo.edit)) state = "done"
          else edits.push({ ...undo.edit, from })
          if (isHere) isWhole &&= undo.isWhole
        } else if (undo.state === "gone" && undo.isReplaced && !isMoveGone) {
          state = "changed-since"
        }
        ;(isHere ? statesHere : states).push(state)
      }
    }
    edits.sort((x, y) => x.at - y.at)
    const sides = {
      before: { path: then.path, text: pair.a.text },
      after: { path: now.path, text: pair.b.text },
    }
    if (joinsOthers(edits, sides, file)) states.push("changed-since")
    all.set(
      id,
      edits.map((edit) => shortest(edit, file.text))
    )
  }
  if (change.twin === null) {
    // It can be that only text beside it differs, which is another change.
    const isNothing = [...all.values()]
      .flat()
      .every(({ remove, insert }) => remove === 0 && insert === "")
    const state = together(states)
    return {
      state: state === "possible" && isNothing ? "done" : state,
      edits: all,
    }
  }

  // Text that is not where it was moved to any more may be anywhere. Then
  // bringing it back would make a second one, or undo what someone else did.
  const isThere = (state: Change["revert"]) =>
    state === "possible" || state === "done"
  const isGone = (state: Change["revert"]) =>
    state === "gone" || state === "done"
  const state =
    isWhole && states.every(isThere) && statesHere.every(isThere) && !isMoveGone
      ? "possible"
      : isMoveGone && states.every(isGone) && statesHere.every(isGone)
        ? "done"
        : "changed-since"
  return { state, edits: all }
}
