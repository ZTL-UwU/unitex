import type { Edit } from "./align.ts"
import type { DiffRow, Piece } from "./types.ts"
import { hasSameWords, hasWords, sizeOf } from "./words.ts"

/** A part of an edit that is in one line. */
export interface Cut extends Edit {
  edit: Edit
}

/** A line that is different, before it is known which change it belongs to. */
export interface ChangedRow {
  row: DiffRow
  /** What to undo for it. Can be empty next to rows that have it. */
  cuts: Cut[]
  /** Whether there is text in it. */
  hasText: boolean
  /** Where headings count for it, in the later text. */
  place: number
  /** Rows with the same number follow each other directly. */
  group: number
}

export interface Rows {
  changed: ChangedRow[]
  /** All of them, if asked for. */
  all: DiffRow[] | null
}

interface Line {
  start: number
  /** After the line break. */
  end: number
}

/**
 * Puts edits into lines. Lines are compared between two line breaks that both
 * texts have, so a change never drags unchanged lines along.
 */
export function rowsOf(
  a: string,
  b: string,
  edits: readonly Edit[],
  withAll: boolean
): Rows {
  const changed: ChangedRow[] = []
  const all: DiffRow[] | null = withAll ? [] : null
  let group = 0
  let doneA = 0
  let doneB = 0
  let line = 1
  let lineBefore = 1

  /** Lines that are the same, from where it stopped. */
  const addSame = (endA: number) => {
    if (all) {
      for (const { start, end } of linesIn(a, doneA, endA)) {
        all.push(plainRow(a.slice(start, end), line++, lineBefore++))
      }
    }
    if (endA > doneA) group++
    doneB += endA - doneA
    doneA = endA
  }

  for (let i = 0; i < edits.length;) {
    const first = edits[i]!
    const start = first.a0 === 0 ? 0 : a.lastIndexOf("\n", first.a0 - 1) + 1
    addSame(Math.max(start, doneA))
    const own: Edit[] = []
    let endA = a.length
    let endB = b.length
    for (; i < edits.length;) {
      const edit = edits[i++]!
      own.push(edit)
      const lineEnd = a.indexOf("\n", edit.a1)
      if (lineEnd < 0 || lineEnd >= (edits[i]?.a0 ?? Infinity)) continue
      endA = lineEnd + 1
      endB = edit.b1 + endA - edit.a1
      break
    }
    const olds = linesIn(a, doneA, endA)
    const news = linesIn(b, doneB, endB)
    const area = new Area(a, b, own, { doneA, doneB })
    for (const each of area.rows(olds, news)) {
      const { row } = each
      if (row.line !== null) row.line = line++
      if (row.lineBefore !== null) row.lineBefore = lineBefore++
      all?.push(row)
      if (row.kind === "same") group++
      else changed.push({ ...each, group })
    }
    // Lines that were only divided in another way are not shown twice.
    lineBefore += olds.length - area.shownBefore
    doneA = endA
    doneB = endB
  }
  addSame(a.length)
  return { changed, all }
}

const plainRow = (text: string, line: number, lineBefore: number): DiffRow => ({
  kind: "same",
  line,
  lineBefore,
  pieces: [{ text: text.replace(/\n$/, ""), state: "same" }],
  change: null,
})

function linesIn(text: string, start: number, end: number): Line[] {
  const lines: Line[] = []
  while (start < end) {
    const found = text.indexOf("\n", start)
    const stop = found < 0 || found >= end ? end : found + 1
    lines.push({ start, end: stop })
    start = stop
  }
  return lines
}

type Row = Omit<ChangedRow, "group">
interface Stretch extends Edit {
  /** Null where both texts are the same. */
  edit: Edit | null
  /** Where it is in both texts together. */
  order: number
}

/** The lines around some edits, between two unchanged line breaks. */
class Area {
  private readonly a: string
  private readonly b: string
  private readonly edits: readonly Edit[]
  private readonly stretches: readonly Stretch[]
  /** How many of the earlier lines have a row with their number. */
  shownBefore = 0

  constructor(
    a: string,
    b: string,
    edits: readonly Edit[],
    start: { doneA: number; doneB: number }
  ) {
    this.a = a
    this.b = b
    this.edits = edits
    this.stretches = [...this.divide(start)]
  }

  rows(olds: Line[], news: Line[]): Row[] {
    const rows = this.findRows(olds, news)
    this.shownBefore = rows.filter(({ row }) => row.lineBefore !== null).length
    return rows
  }

  private findRows(olds: Line[], news: Line[]): Row[] {
    const textOf = (text: string, lines: Line[]) =>
      lines.length > 0 ? text.slice(lines[0]!.start, lines.at(-1)!.end) : ""
    if (
      olds.length > 0 &&
      news.length > 0 &&
      hasSameWords(textOf(this.a, olds), textOf(this.b, news))
    ) {
      return this.reflowed(olds, news)
    }
    if (olds.length === 1 && news.length === 1) {
      const mixed = this.mixed(olds[0]!, news[0]!)
      if (mixed) return [mixed]
    }
    return this.separate(olds, news)
  }

  private reflowed(olds: Line[], news: Line[]): Row[] {
    const cuts = this.edits.map((edit) => ({ ...edit, edit }))
    return news.map(({ start, end }, i) => {
      const text = this.b.slice(start, end).replace(/\n$/, "")
      return {
        row: {
          kind: "reflowed",
          line: 0,
          lineBefore: i < olds.length ? 0 : null,
          pieces: text ? [{ text, state: "same" }] : [],
          change: null,
        },
        cuts: i === 0 ? cuts : [],
        hasText: hasWords(text),
        place: end,
      }
    })
  }

  /** One line in which little changed is easier to read in one piece. */
  private mixed(old: Line, now: Line): Row | null {
    const pieces: Piece[] = []
    const cuts: Cut[] = []
    let changed = 0
    let size = 0
    for (const stretch of this.stretches) {
      const { a0, a1, b0, b1, edit } = stretch
      const removed = edit ? this.a.slice(a0, a1) : ""
      const later = this.b.slice(b0, b1)
      const amount = sizeOf(removed) + sizeOf(later)
      size += amount
      if (edit) {
        changed += amount
        cuts.push({ ...edit, edit })
      }
      addPiece(pieces, removed, "removed")
      addPiece(pieces, later, edit ? "added" : "same")
    }
    if (changed > size / 2) return null
    return {
      row: { kind: "mixed", line: 0, lineBefore: 0, pieces, change: null },
      cuts,
      hasText: old.end > old.start,
      place: now.end,
    }
  }

  private separate(olds: Line[], news: Line[]): Row[] {
    const before = this.oneSided(olds, "removed")
    const after = this.oneSided(news, "added")
    // A line is the same if all of its text is, and it is a line on both sides.
    const unchanged = new Map<number, (typeof before)[number]>()
    for (const line of before) {
      if (line.isSame) unchanged.set(line.order, line)
    }
    const rows: Row[] = []
    let removed: Row[] = []
    let added: Row[] = []
    const flush = () => {
      rows.push(...removed, ...added)
      removed = []
      added = []
    }
    const matched = new Set<unknown>()
    for (const line of after) {
      const old = line.isSame ? unchanged.get(line.order) : undefined
      if (old && old.text === line.text) {
        matched.add(old)
        matched.add(line)
      }
    }
    // The line break after such a line can still be an edit.
    const orphans: Cut[] = []
    const lines = [
      ...before.filter((line) => !matched.has(line)),
      ...after,
    ].sort((x, y) => x.order - y.order)
    for (const line of lines) {
      if (matched.has(line)) {
        flush()
        orphans.push(...unchanged.get(line.order)!.cuts, ...line.cuts)
        rows.push({ ...line, row: plainRow(line.text, 0, 0) })
      } else (line.row.kind === "removed" ? removed : added).push(line)
    }
    flush()
    for (const cut of orphans) {
      const changed = rows.filter(({ row }) => row.kind !== "same")
      const next = changed.find(({ cuts }) => (cuts[0]?.b0 ?? -1) >= cut.b0)
      ;(next ?? changed.at(-1))?.cuts.push(cut)
    }
    return rows
  }

  private oneSided(lines: Line[], state: "removed" | "added") {
    const isOld = state === "removed"
    const source = isOld ? this.a : this.b
    const endOf = ({ a1, b1 }: Edit) => (isOld ? a1 : b1)
    let first = 0
    return lines.map((line) => {
      const pieces: Piece[] = []
      const cuts: Cut[] = []
      let order: number | null = null
      let place = line.end
      let isSame = true
      while (endOf(this.stretches[first]!) <= line.start) first++
      for (let i = first; i < this.stretches.length; i++) {
        const { edit, order: at, ...stretch } = this.stretches[i]!
        const start = isOld ? stretch.a0 : stretch.b0
        if (start >= line.end) break
        const from = Math.max(start, line.start)
        const to = Math.min(endOf(stretch), line.end)
        if (from >= to) continue
        const text = source.slice(from, to)
        if (order === null) {
          order = at + from - start
          if (edit && !isOld) order += edit.a1 - edit.a0
          if (isOld) place = stretch.b0 + (edit ? 0 : from - start)
        }
        if (edit && text !== "\n") isSame = false
        addPiece(pieces, text, edit ? state : "same")
        if (!edit) continue
        cuts.push(
          isOld
            ? { a0: from, a1: to, b0: edit.b0, b1: edit.b0, edit }
            : { a0: edit.a1, a1: edit.a1, b0: from, b1: to, edit }
        )
      }
      const text = source.slice(line.start, line.end).replace(/\n$/, "")
      const row: DiffRow = {
        kind: state,
        line: isOld ? null : 0,
        lineBefore: isOld ? 0 : null,
        pieces,
        change: null,
      }
      const hasText = text.trim() !== ""
      return { row, cuts, hasText, place, order: order ?? 0, isSame, text }
    })
  }

  /** What is the same and what is not, in one order for both texts. */
  private *divide(start: { doneA: number; doneB: number }): Generator<Stretch> {
    let a0 = start.doneA
    let b0 = start.doneB
    let order = 0
    for (const edit of this.edits) {
      if (edit.a0 > a0) {
        yield { a0, a1: edit.a0, b0, b1: edit.b0, edit: null, order }
        order += edit.a0 - a0
      }
      yield { ...edit, edit, order }
      order += edit.a1 - edit.a0 + edit.b1 - edit.b0
      a0 = edit.a1
      b0 = edit.b1
    }
    // Up to the end of the line in both.
    const end = this.a.indexOf("\n", a0) + 1 || this.a.length
    if (end > a0) {
      yield { a0, a1: end, b0, b1: b0 + end - a0, edit: null, order }
    }
  }
}

/** Without line breaks, which the rows say already. */
export function addPiece(
  pieces: Piece[],
  source: string,
  state: Piece["state"]
): void {
  const text = source.replace(/\n$/, "")
  const last = pieces.at(-1)
  if (!text) return
  if (last?.state === state) last.text += text
  else pieces.push({ text, state })
}
