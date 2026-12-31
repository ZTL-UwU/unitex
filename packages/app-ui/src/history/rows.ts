import type {
  Change,
  ChangeKind,
  DiffRow,
  FileComparison,
  Piece,
} from "@unitex/history"

import type { ColouredPiece } from "./types.ts"

/** Unchanged lines that stay in view around a change. */
const NEAR = 2
/** Fewer unchanged lines than this are not worth folding. */
const MIN_FOLD = 4
/** Of a new or deleted file. */
const WHOLE_FILE = { shown: 8, limit: 12 }
/** Of a long passage that was deleted. */
const DELETED = { shown: 3, limit: 10 }

const ofWholeFile = new Set<ChangeKind>([
  "new-file",
  "deleted-file",
  "renamed",
  "picture",
])
/** Those have no lines of their own and stand at the top. */
export const isOfFile = ({ kind }: Pick<Change, "kind">) =>
  ofWholeFile.has(kind)

/** One thing below the other in the source of a file. */
export type Item =
  /** Rows from `start` up to, and without, `end`. */
  | { type: "rows"; start: number; end: number }
  /** Unchanged lines that are folded. */
  | { type: "skipped"; key: string; count: number }
  /** The rest of a long deletion, or of a new or deleted file. */
  | { type: "rest"; key: string; count: number; of: "deletion" | "file" }
  /** Who made a change, above the unchanged lines that lead to it. */
  | { type: "changes"; changes: Change[] }
  /** What was just reverted. */
  | { type: "done" }

export interface Folding {
  /** Keys of what someone unfolded. */
  open: ReadonlySet<string>
  /** Unfolds all unchanged lines. */
  isFull: boolean
}

/**
 * What to draw for the rows of a file. `done` is the row where something was
 * just reverted, or their number for the end.
 */
export function layOut(
  file: Pick<FileComparison, "status" | "rows" | "changes">,
  done: number | null,
  { open, isFull }: Folding
): Item[] {
  const rows = file.rows ?? []
  const items: Item[] = []
  const add = (row: number) => {
    const last = items.at(-1)
    if (last?.type === "rows" && last.end === row) last.end = row + 1
    else items.push({ type: "rows", start: row, end: row + 1 })
  }

  if (file.status !== "changed") {
    const isShort =
      isFull || open.has("rest") || rows.length <= WHOLE_FILE.limit
    const shown = isShort ? rows.length : WHOLE_FILE.shown
    if (shown > 0) items.push({ type: "rows", start: 0, end: shown })
    if (shown < rows.length) {
      const count = rows.length - shown
      items.push({ type: "rest", key: "rest", count, of: "file" })
    }
    return items
  }

  const keep = keptRows(rows, done)
  const cards = cardsOf(file)
  const length = new Map<string, number>()
  for (const { kind, change } of rows) {
    if (kind === "removed" && change)
      length.set(change, (length.get(change) ?? 0) + 1)
  }
  const deleted = new Map<string, number>()
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (!keep[i]) {
      let end = i
      while (end < rows.length && !keep[end]) end++
      const key = `skipped:${row.lineBefore}`
      if (!isFull && !open.has(key) && end - i >= MIN_FOLD) {
        items.push({ type: "skipped", key, count: end - i })
      } else {
        for (let row = i; row < end; row++) add(row)
      }
      i = end - 1
      continue
    }
    const card = cards.get(i)
    if (card) items.push({ type: "changes", changes: card })
    if (i === done) items.push({ type: "done" })
    const { change } = row
    if (change && row.kind === "removed") {
      const long = length.get(change)!
      const key = `deletion:${change}`
      if (long > DELETED.limit && !open.has(key)) {
        const before = deleted.get(change) ?? 0
        deleted.set(change, before + 1)
        if (before === DELETED.shown) {
          const count = long - DELETED.shown
          items.push({ type: "rest", key, count, of: "deletion" })
        }
        if (before >= DELETED.shown) continue
      }
    }
    add(i)
  }
  if (done !== null && done >= rows.length) items.push({ type: "done" })
  return items
}

/** Changes this close in time are of the same visit. */
const SAME_TIME_MS = 30 * 60_000
/** These say something of their own. */
const isPlain = ({ kind }: Change) =>
  kind === "added" || kind === "removed" || kind === "reworded"

/**
 * Which changes share a card, by the row that it is above. Those of one time
 * with nothing between them share one, whoever wrote them.
 */
function cardsOf({
  rows,
  changes,
}: Pick<FileComparison, "rows" | "changes">): Map<number, Change[]> {
  const byId = new Map(changes.map((change) => [change.id, change]))
  const cards = new Map<number, Change[]>()
  const seen = new Set<string>()
  let card: Change[] = []
  /** The row after the last change. */
  let free = 0
  /** Whether there was text since. */
  let isApart = true
  for (const [i, row] of (rows ?? []).entries()) {
    const change = row.change && byId.get(row.change)
    if (!change || isOfFile(change)) {
      isApart ||= wholeText(row).trim() !== ""
      continue
    }
    if (!seen.has(change.id)) {
      seen.add(change.id)
      const fits =
        !isApart &&
        [change, ...card].every(isPlain) &&
        card.every(
          ({ start, end }) =>
            change.start - end < SAME_TIME_MS &&
            start - change.end < SAME_TIME_MS
        )
      if (fits) card.push(change)
      else cards.set(Math.max(free, i - NEAR), (card = [change]))
    }
    free = i + 1
    isApart = false
  }
  return cards
}

/** All cards of a file, from its top. */
export const cardsIn = (file: FileComparison): Change[][] => [
  ...file.changes.filter(isOfFile).map((change) => [change]),
  ...cardsOf(file).values(),
]

/** Changed rows, those around them, and those around what was just reverted. */
function keptRows(rows: readonly DiffRow[], done: number | null): boolean[] {
  const keep = rows.map(() => false)
  const around = (row: number) => {
    const end = Math.min(rows.length - 1, row + NEAR)
    for (let i = Math.max(0, row - NEAR); i <= end; i++) keep[i] = true
  }
  for (const [i, { change }] of rows.entries()) if (change) around(i)
  if (done !== null) around(Math.min(done, rows.length - 1))
  return keep
}

/** Where a change begins, as a line of the earlier state. */
export type DonePlace = { line: number } | "end"

/**
 * Finds a change again after it was reverted. The earlier state is then still
 * the same, and so are the numbers of its lines.
 */
export function placeOf(rows: readonly DiffRow[], change: string): DonePlace {
  const start = rows.findIndex((row) => row.change === change)
  const next = rows.slice(start).find(({ lineBefore }) => lineBefore !== null)
  return next ? { line: next.lineBefore! } : "end"
}
export function rowAt(rows: readonly DiffRow[], place: DonePlace): number {
  if (place === "end") return rows.length
  const row = rows.findIndex(
    ({ lineBefore }) => lineBefore !== null && lineBefore >= place.line
  )
  return row < 0 ? rows.length : row
}

/**
 * A file whose only change was reverted. A comparison has no files without
 * changes, but people want to see what they did.
 */
export function withoutChanges(file: FileComparison): FileComparison {
  const path = file.was ?? file.path
  const same = { ...file, path, was: null, changes: [], after: file.before }
  if (file.status === "new") return { ...same, status: "deleted", rows: null }
  if (!file.rows) return { ...same, status: "changed" }
  const rows = file.rows.flatMap((row): DiffRow[] => {
    if (row.lineBefore === null) return []
    const text = textOf(row.pieces, "earlier")
    return [
      {
        kind: "same",
        line: row.lineBefore,
        lineBefore: row.lineBefore,
        pieces: [{ text, state: "same" }],
        change: null,
      },
    ]
  })
  return { ...same, status: "changed", rows }
}

export const textOf = (pieces: readonly Piece[], side: "earlier" | "later") =>
  pieces
    .filter(({ state }) => state !== (side === "later" ? "removed" : "added"))
    .map(({ text }) => text)
    .join("")

/** Everything in a line, as it is drawn. */
export const wholeText = ({ pieces }: DiffRow) =>
  pieces.map(({ text }) => text).join("")

/** If only a part of the line changed, that part is marked in it. */
export const hasMarks = ({ kind, pieces }: DiffRow) =>
  kind === "mixed" ||
  ((kind === "added" || kind === "removed") &&
    pieces.some(
      ({ text, state }) => state === "same" && /[\p{L}\p{N}]/u.test(text)
    ))

/** Text with one look. */
export interface Stretch extends Omit<ColouredPiece, "text"> {
  text: string
  state: Piece["state"]
}

/**
 * Lays the colours of a line over its pieces. They are those of the later
 * state, or of the earlier one for a removed line. Colours that do not fit the
 * text are left out.
 */
export function stretches(
  row: DiffRow,
  colours: readonly ColouredPiece[] | undefined
): Stretch[] {
  const other = row.kind === "removed" ? "added" : "removed"
  const line = row.pieces.filter(({ state }) => state !== other)
  const isFitting =
    colours &&
    colours.map(({ text }) => text).join("") ===
      line.map(({ text }) => text).join("")
  const plain = { color: null, isBold: false, isItalic: false }
  if (!isFitting) return row.pieces.map((piece) => ({ ...plain, ...piece }))

  const result: Stretch[] = []
  let index = 0
  let used = 0
  for (const { text, state } of row.pieces) {
    if (state === other) {
      result.push({ ...plain, text, state })
      continue
    }
    for (let at = 0; at < text.length;) {
      const colour = colours[index]!
      const part = colour.text.slice(used, used + text.length - at)
      if (part) result.push({ ...colour, text: part, state })
      at += part.length
      used += part.length
      if (used === colour.text.length) {
        index++
        used = 0
      }
    }
  }
  return result
}

/** The first that is worth reading, which a new name of a file is not. */
export function firstChange(
  files: readonly FileComparison[],
  preferred: string | null
): string | null {
  const inFile = files.find(({ id }) => id === preferred)
  const changes = [
    ...(inFile?.changes ?? []),
    ...files.flatMap(({ changes }) => changes),
  ]
  const best = changes.find(({ kind }) => kind !== "renamed") ?? changes[0]
  return best?.id ?? null
}
