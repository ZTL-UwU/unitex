import type { FileId } from "@unitex/project-model"
import type * as Y from "yjs"

import { align, type Edit } from "./align.ts"
import {
  findMoves,
  gatherChanges,
  type Pair,
  type RowsOfFile,
  type TextChange,
} from "./changes.ts"
import type { FileThen, Past } from "./past.ts"
import { rowsOf } from "./rows.ts"
import type { Author, DiffRow, Moment, Place } from "./types.ts"
import { changesBetween, sideAt, sidesAt, type Source } from "./weave.ts"

/** A file between two moments. `then` and `now` are never both null. */
export interface FileDiff {
  id: FileId
  then: FileThen | null
  now: FileThen | null
  /** What happened to the file itself. */
  own: OwnChange[]
  /** For text that is there on both sides, with what differs. */
  pair: Pair | null
  edits: Edit[]
  changes: TextChange[]
  rows: DiffRow[] | null
  /** The later text, if the file did not have text before. */
  text: string | null
}

export interface OwnChange {
  id: string
  kind: "new-file" | "deleted-file" | "renamed" | "picture"
  authors: Author[]
  start: number
  end: number
  place: Place
}

export const isSameFile = (a: FileThen | null, b: FileThen | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.path === b.path &&
    a.text === b.text &&
    a.blob?.hash === b.blob?.hash)

/** The files that differ between two moments, or those of `only` that do. */
export function diffProject(
  past: Past,
  a: Moment,
  b: Moment,
  sittingOf: (source: Source) => number,
  { withRows = false, only }: { withRows?: boolean; only?: Set<FileId> } = {}
): FileDiff[] {
  const before = past.filesAt(a).files
  const after = past.filesAt(b).files
  const found: { diff: FileDiff; lines: RowsOfFile }[] = []
  for (const id of only ?? new Set([...before.keys(), ...after.keys()])) {
    const then = before.get(id) ?? null
    const now = after.get(id) ?? null
    if (!then && !now) continue
    const own = ownChanges(past, id, then, now, a, b)
    const diff: FileDiff = {
      id,
      then,
      now,
      own,
      pair: null,
      edits: [],
      changes: [],
      rows: null,
      text: null,
    }
    let lines: RowsOfFile = { rows: [] }
    if (then?.text && now?.text) {
      const isTextSame =
        then.text === now.text &&
        !changesBetween(past.weave(now.text).moments, a, b)
      if (isTextSame && own.length === 0) continue
      const { pair, edits } = comparePair(past, then.text, now.text, a, b)
      const rows = rowsOf(pair.a.text, pair.b.text, edits, withRows)
      Object.assign(diff, { pair, edits, rows: rows.all })
      lines = { rows: rows.changed }
    } else if (withRows && then && now) {
      // Text that became a binary file, or the reverse, has no lines to show.
      if (now.text) diff.text = past.textAt(now.text, b)
    } else if (withRows) {
      const text = now?.text ?? then?.text
      const change = own[0]!.id
      if (text) {
        const all = past.textAt(text, now ? b : a)
        diff.rows = wholeFile(all, now ? "added" : "removed", change)
        if (now) diff.text = all
      }
    }
    if (lines.rows.length > 0 || own.length > 0) found.push({ diff, lines })
  }

  findMoves(found.map(({ lines }) => lines))
  const ends = new Map<number, TextChange[]>()
  for (const { diff, lines } of found) {
    const { id, now, pair } = diff
    if (!pair) continue
    diff.changes = gatherChanges(id, now!.path, pair, lines, sittingOf)
    for (const change of diff.changes) {
      if (change.move === null) continue
      const other = ends.get(change.move)
      if (other) other.push(change)
      else ends.set(change.move, [change])
    }
  }
  for (const [one, other] of ends.values()) {
    if (!one || !other) continue
    one.twin = other.id
    other.twin = one.id
  }
  return found.map(({ diff }) => diff)
}

/** One text at one moment, and the same or another one at a later moment. */
export function comparePair(
  past: Past,
  then: Y.Text,
  now: Y.Text,
  a: Moment,
  b: Moment
): { pair: Pair; edits: Edit[] } {
  const { runs } = past.weave(now)
  const isOne = then === now
  const sides = sidesAt(runs, a, b)
  const left = isOne ? sides.a : sideAt(past.weave(then).runs, a)
  return {
    pair: {
      a: left,
      b: sides.b,
      from: a,
      to: b,
      isOne,
      runs,
      otherwise: past.sourceAt(b),
    },
    edits: align(left.text, sides.b.text, isOne ? sides.blocks : []),
  }
}

function ownChanges(
  past: Past,
  id: FileId,
  then: FileThen | null,
  now: FileThen | null,
  a: Moment,
  b: Moment
): OwnChange[] {
  if (isSameFile(then, now)) return []
  const events = past.eventsOf(id, a, b)
  const make = (
    kind: OwnChange["kind"],
    key: "file" | "path" | "blob",
    place: Place
  ): OwnChange => {
    const event = events.findLast((e) => e.key === key) ?? events.at(-1)
    const { user, start, end } = event?.source ?? past.sourceAt(b)
    return { id: `${id}:${kind}`, kind, authors: [user], start, end, place }
  }
  if (!then) {
    return [make("new-file", "file", { type: "added", path: now!.path })]
  }
  const { path: was } = then
  if (!now) {
    return [make("deleted-file", "file", { type: "deleted", path: was })]
  }
  const { path } = now
  const own: OwnChange[] = []
  // Making way for another file with the same name is not renaming.
  if (path !== was && events.some(({ key }) => key === "path")) {
    own.push(make("renamed", "path", { type: "renamed", path, was }))
  }
  if (then.kind !== now.kind || then.blob?.hash !== now.blob?.hash) {
    own.push(make("picture", "blob", { type: "picture", path }))
  }
  return own
}

function wholeFile(
  text: string,
  kind: "added" | "removed",
  change: string
): DiffRow[] {
  const lines = text.split("\n")
  if (lines.at(-1) === "") lines.pop()
  return lines.map((text, i) => ({
    kind,
    line: kind === "added" ? i + 1 : null,
    lineBefore: kind === "removed" ? i + 1 : null,
    pieces: text ? [{ text, state: kind }] : [],
    change,
  }))
}
