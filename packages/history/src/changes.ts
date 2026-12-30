import type { FileId, ProjectPath } from "@unitex/project-model"

import type { Edit } from "./align.ts"
import { headingsOf } from "./places.ts"
import type { ChangedRow, Cut } from "./rows.ts"
import type { Author, ChangeKind, DiffRow, Moment, Place } from "./types.ts"
import { isThere, type Run, type Side, type Source } from "./weave.ts"
import { countWords, FEW_WORDS, hasWords, onOneLine, sizeOf } from "./words.ts"

/** Text of one file at two moments. */
export interface Pair {
  a: Side
  b: Side
  from: Moment
  to: Moment
  /** Whether it is one `Y.Text`, so that the same characters are the same. */
  isOne: boolean
  /** All text of the later one. */
  runs: readonly Run[]
  /** What to name if nobody is known to have done something. */
  otherwise: Source
}

/** Change in a text, with what it takes to undo and describe it. */
export interface TextChange {
  id: string
  kind: ChangeKind
  rows: DiffRow[]
  /** Taking it back puts `a0` to `a1` in the place of `b0` to `b1`. */
  edits: Edit[]
  authors: Author[]
  start: number
  end: number
  place: Place
  added: string
  removed: string
  twin: string | null
  /** The number of a move. Both ends have the same one. */
  move: number | null
}

/** Rows of a file, before they are gathered into changes. */
export interface RowsOfFile {
  rows: (ChangedRow & { move?: number })[]
}

/** A bit of someone's work. */
interface Work {
  source: Source
  size: number
}

/** Who made a stretch come or go, and how much of it. */
export function workIn(pair: Pair, cuts: readonly Edit[]): Work[] {
  const work: Work[] = []
  const { a, b, from, to, isOne } = pair
  for (const { a0, a1, b0, b1 } of cuts) {
    for (const { run, ...part } of a.runsIn(a0, a1)) {
      if ((isOne && isThere(run, to)) || !run.goneBy) continue
      // Gone at a later moment than this, if another text took its place.
      if (run.to > to) continue
      const size = sizeOf(run.text, part.from, part.to)
      work.push({ source: run.goneBy, size })
    }
    for (const { run, ...part } of b.runsIn(b0, b1)) {
      if (isOne && isThere(run, from)) continue
      const size = sizeOf(run.text, part.from, part.to)
      work.push({ source: run.by, size })
    }
  }
  return work
}

/** Whoever did most first. */
export function authorsOf(work: Iterable<Work>): Author[] {
  const sizes = new Map<Author, number>()
  for (const { source, size } of work) {
    sizes.set(source.user, (sizes.get(source.user) ?? 0) + size)
  }
  const all = [...sizes].sort(([, x], [, y]) => y - x)
  const real = all.filter(([, size]) => size > 0)
  return (real.length > 0 ? real : all).map(([author]) => author)
}

export function timesOf(sources: readonly Source[]) {
  return {
    start: Math.min(...sources.map(({ start }) => start)),
    end: Math.max(...sources.map(({ end }) => end)),
  }
}

/**
 * Marks whole lines that went in one place and came in another, also in
 * another file. Such text has to be the same and not trivially short.
 */
export function findMoves(files: readonly RowsOfFile[]): void {
  type Place = { file: RowsOfFile; index: number }
  const gone = new Map<string, Place[]>()
  const textOf = ({ row }: ChangedRow) =>
    row.pieces
      .map(({ text }) => text)
      .join("")
      .trim()
  const isWhole = ({ row }: ChangedRow, kind: DiffRow["kind"]) =>
    row.kind === kind &&
    row.pieces.every(({ text, state }) => state !== "same" || !hasWords(text))
  for (const file of files) {
    for (const [index, row] of file.rows.entries()) {
      if (!isWhole(row, "removed") || !row.hasText) continue
      const text = textOf(row)
      const places = gone.get(text)
      if (places) places.push({ file, index })
      else gone.set(text, [{ file, index }])
    }
  }
  if (gone.size === 0) return

  let count = 0
  for (const file of files) {
    for (let i = 0; i < file.rows.length; i++) {
      const first = file.rows[i]!
      if (!isWhole(first, "added") || !first.hasText) continue
      let best: { place: Place; length: number } | null = null
      for (const place of (gone.get(textOf(first)) ?? []).slice(0, 20)) {
        const length = sameLength(place, i, file)
        if (length > (best?.length ?? 0)) best = { place, length }
      }
      if (!best) continue
      const { place, length } = best
      const words = file.rows
        .slice(i, i + length)
        .reduce((sum, row) => sum + countWords(textOf(row)), 0)
      if (words < FEW_WORDS) continue
      count++
      for (let k = 0; k < length; k++) {
        place.file.rows[place.index + k]!.move = count
        file.rows[i + k]!.move = count
      }
      i += length - 1
    }
  }

  /** How many rows from these two places on are the same, with the last text. */
  function sameLength(place: Place, index: number, file: RowsOfFile) {
    let length = 0
    let upToText = 0
    for (;;) {
      const old = place.file.rows[place.index + length]
      const now = file.rows[index + length]
      if (
        !old ||
        !now ||
        old.move !== undefined ||
        now.move !== undefined ||
        !isWhole(old, "removed") ||
        !isWhole(now, "added") ||
        old.group !== place.file.rows[place.index]!.group ||
        now.group !== file.rows[index]!.group ||
        textOf(old) !== textOf(now)
      ) {
        return upToText
      }
      length++
      if (old.hasText) upToText = length
    }
  }
}

/** Neighbouring lines by the same people in the same sitting are one change. */
export function gatherChanges(
  file: FileId,
  path: ProjectPath,
  pair: Pair,
  { rows }: RowsOfFile,
  sittingOf: (source: Source) => number
): TextChange[] {
  interface Draft {
    key: string | null
    sitting: number
    group: number
    move: number | null
    rows: ChangedRow[]
    work: Work[]
    /** Whether the last line had no text. */
    isAfterGap: boolean
  }
  const drafts: Draft[] = []
  for (const row of rows) {
    const work = workIn(pair, row.cuts)
    const isNeutral = !row.hasText || work.length === 0
    const move = row.move ?? null
    const key =
      move !== null
        ? `${row.row.kind} ${move}`
        : isNeutral
          ? null
          : `${row.row.kind === "reflowed"} ${authorsOf(work).sort().join()}`
    const sitting = Math.max(
      -1,
      ...work.filter(({ size }) => size > 0).map((w) => sittingOf(w.source))
    )
    const last = drafts.at(-1)
    const isJoined =
      last &&
      last.group === row.group &&
      (key === null ||
        last.key === null ||
        // Two paragraphs that went at different times are two changes, but what
        // moved together is one.
        (last.key === key &&
          (move !== null || !last.isAfterGap || last.sitting === sitting)))
    if (isJoined) {
      last.rows.push(row)
      last.work.push(...work)
      if (last.key === null) Object.assign(last, { key, move, sitting })
      last.isAfterGap = !row.hasText
    } else {
      drafts.push({
        key,
        sitting,
        move,
        group: row.group,
        rows: [row],
        work,
        isAfterGap: !row.hasText,
      })
    }
  }

  const headings = headingsOf(path, pair.b.text)
  const ids = new Set<string>()
  const changes: TextChange[] = []
  for (const [i, draft] of drafts.entries()) {
    const edits = joinCuts(draft.rows.flatMap(({ cuts }) => cuts))
    if (edits.length === 0) {
      // Nothing to undo: these lines only belong to those beside them.
      const near = drafts[i + 1]
      const before = changes.at(-1)
      if (near?.group === draft.group) near.rows.unshift(...draft.rows)
      else before?.rows.push(...draft.rows.map(({ row }) => row))
      for (const { row } of draft.rows) row.change = before?.id ?? null
      continue
    }
    const isReflowed = draft.rows.every(({ row }) => row.kind === "reflowed")
    const added = isReflowed ? "" : shorten(pair.b.text, edits, "b0", "b1")
    const removed = isReflowed ? "" : shorten(pair.a.text, edits, "a0", "a1")
    const { work } = draft
    if (work.length === 0) work.push({ source: pair.otherwise, size: 0 })
    let id = `${file}:${firstCharacter(pair, edits)}`
    while (ids.has(id)) id += "+"
    ids.add(id)
    const onset = draft.rows.find(({ hasText }) => hasText) ?? draft.rows[0]!
    const heading = headings.findLast(({ at }) => at < onset.place)?.text
    const change: TextChange = {
      id,
      kind: kindOf(draft.move, added, removed, pair, edits),
      rows: draft.rows.map(({ row }) => row),
      edits,
      authors: authorsOf(work),
      ...timesOf(work.map(({ source }) => source)),
      place: heading
        ? { type: "heading", text: heading }
        : { type: "file", path },
      added,
      removed,
      twin: null,
      move: draft.move,
    }
    for (const row of change.rows) row.change = id
    changes.push(change)
  }
  return changes
}

/** Parts of one edit that this change has all of become one again. */
function joinCuts(cuts: readonly Cut[]): Edit[] {
  const edits: Edit[] = []
  const inOrder = [...cuts].sort((x, y) => x.a0 - y.a0 || x.b0 - y.b0)
  let last: Edit | null = null
  for (const { edit, a0, a1, b0, b1 } of inOrder) {
    const before = edits.at(-1)
    if (before && last === edit && before.a1 === a0 && before.b1 === b0) {
      before.a1 = a1
      before.b1 = b1
    } else edits.push({ a0, a1, b0, b1 })
    last = edit
  }
  return edits
}

/** The changed text on one line, with gaps where the rest stayed. */
function shorten(
  text: string,
  edits: readonly Edit[],
  start: "a0" | "b0",
  end: "a1" | "b1"
): string {
  let result = ""
  let last: number | null = null
  for (const edit of edits) {
    if (edit[start] === edit[end]) continue
    if (last !== null) {
      const between = text.slice(last, edit[start])
      result += hasWords(between) ? " … " : between
    }
    result += text.slice(edit[start], edit[end])
    last = edit[end]
  }
  return onOneLine(result)
}

/** Names a change by a character that only one of the two texts has. */
function firstCharacter(pair: Pair, edits: readonly Edit[]): string {
  let any = ""
  for (const { a0, a1, b0, b1 } of edits) {
    for (const [side, start, end, other] of [
      [pair.a, a0, a1, pair.to],
      [pair.b, b0, b1, pair.from],
    ] as const) {
      for (const { run, from } of side.runsIn(start, end)) {
        const name = `${run.client.toString(36)}-${run.clock + from}`
        if (!pair.isOne || !isThere(run, other)) return name
        any ||= name
      }
    }
  }
  return any
}

function kindOf(
  move: number | null,
  added: string,
  removed: string,
  pair: Pair,
  edits: readonly Edit[]
): ChangeKind {
  if (!added && !removed) return "reflowed"
  if (move !== null) return added ? "moved-here" : "moved-away"
  if (!added) return "removed"
  if (removed) return "reworded"
  return pair.isOne && edits.every((edit) => findEarlier(pair, edit))
    ? "returned"
    : "added"
}

/**
 * Whether what came was there before the earlier moment, in the same place.
 * Then its first characters are still beside the new ones, deleted.
 */
export function findEarlier(
  { b, from, to, runs }: Pair,
  { b0, b1 }: Edit
): { first: number; last: number } | null {
  const wanted = onOneLine(b.text.slice(b0, b1))
  if (!wanted) return { first: 0, last: -1 }
  // An edit can begin with a space that was there all the time.
  const start = b.runsIn(b0, b1).find(({ run }) => !isThere(run, from))
  const found = start ? runs.indexOf(start.run) : -1
  if (found < 0) return null
  const isBeside = (run: Run | undefined) =>
    run !== undefined && !(isThere(run, from) && isThere(run, to))
  let first = found
  while (isBeside(runs[first - 1])) first--
  let last = found
  while (isBeside(runs[last + 1])) last++
  const beside = runs.slice(first, last + 1)
  const ends = new Set(beside.filter((run) => run.to <= from).map((r) => r.to))
  for (const end of [...ends].sort((x, y) => y - x).slice(0, 20)) {
    const wasThere = (run: Run) => run.from < end && run.to >= end
    const text = beside.filter(wasThere).map((run) => run.text)
    if (!onOneLine(text.join("")).includes(wanted)) continue
    return {
      first: first + beside.findIndex(wasThere),
      last: first + beside.findLastIndex(wasThere),
    }
  }
  return null
}
