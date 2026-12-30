import type { PageBox, PageLocation } from "@unitex/compiler-api"
import type {
  Author,
  Comparison,
  DiffRow,
  FileComparison,
} from "@unitex/history"
import type { PageMark } from "@unitex/preview"
import type { FileId } from "@unitex/project-model"

import { joined, type LinePlace, onOneRow, type PageLines } from "./lines.ts"

export type Side = "before" | "after"

export interface PageMarks {
  marks: PageMark[]
  /**
   * Where to go for each change. For one that this side does not show, it is
   * what stands before its place. Missing if there is nothing to go to.
   */
  places: ReadonlyMap<string, PageBox>
}

const lineOn = (row: DiffRow, side: Side) =>
  side === "after" ? row.line : row.lineBefore

/** What changed, on the pages of one of the two states. */
export function makeMarks(
  { files }: Comparison,
  side: Side,
  lines: PageLines,
  peopleOf: (authors: readonly Author[]) => PageMark["people"]
): PageMarks {
  const marks: PageMark[] = []
  const places = new Map<string, PageBox>()
  const onPages = new Map<number, PageBox[]>()
  for (const file of lines.values()) {
    for (const box of [...file.values()].flatMap(({ boxes }) => boxes)) {
      const own = onPages.get(box.page) ?? []
      onPages.set(box.page, own)
      own.push(box)
    }
  }
  for (const file of files) {
    const own = lines.get(file.id)
    const changes = new Map(file.changes.map((change) => [change.id, change]))
    const boxes = new Map<string, PageBox[]>()
    if (file.rows) {
      for (const [change, row] of changedRows(file.rows)) {
        const kind = changes.get(change)?.kind
        if (kind === "reflowed" || kind === "renamed") continue
        boxes.set(change, boxesOf(row, side, own))
      }
    } else {
      for (const { id, kind } of file.changes) {
        if (kind !== "renamed") boxes.set(id, picturesOf(file, side, lines))
      }
    }

    for (const { id, kind, authors } of file.changes) {
      const found = boxes.get(id) ?? []
      const near = found[0] ?? nearest(file, id, side, own)
      if (near) places.set(id, near)
      if (found.length === 0) continue
      marks.push({
        id,
        kind: kind.startsWith("moved")
          ? "moved"
          : side === "after"
            ? "added"
            : "removed",
        boxes: found,
        bars: barsOf(found, onPages),
        people: peopleOf(authors),
      })
    }
  }
  return { marks, places }
}

/** The rows of each change together. */
function changedRows(rows: readonly DiffRow[]): Map<string, DiffRow[]> {
  const result = new Map<string, DiffRow[]>()
  for (const row of rows) {
    if (!row.change) continue
    const own = result.get(row.change) ?? []
    result.set(row.change, own)
    own.push(row)
  }
  return result
}

function boxesOf(
  rows: readonly DiffRow[],
  side: Side,
  lines: ReadonlyMap<number, LinePlace> | undefined
): PageBox[] {
  const words = new Map<number, readonly PageBox[]>()
  const whole: PageBox[] = []
  const state = side === "after" ? "added" : "removed"
  const other = side === "after" ? "removed" : "added"
  for (const row of rows) {
    const line = lineOn(row, side)
    const place = line === null ? undefined : lines?.get(line)
    if (!place || row.kind === "reflowed" || row.kind === "same") continue
    /** The stretches of the line that changed, and whether all of it did. */
    const stretches: { start: number; end: number }[] = []
    let isWhole = true
    let at = 0
    for (const { text, state: own } of row.pieces) {
      if (own === other) continue
      const end = at + text.length
      const isSeen = place.visible.slice(at, end).trim() !== ""
      if (own === state && isSeen) stretches.push({ start: at, end })
      else if (own === "same" && /[\p{L}\p{N}]/u.test(text)) isWhole = false
      at = end
    }
    if (stretches.length === 0) continue
    const changed = place.words.filter(({ start, end }) =>
      stretches.some((part) => start < part.end && end > part.start)
    )
    // Such as a formula, of which only the line is known.
    if (changed.length === 0 || (isWhole && isLarger(place)))
      whole.push(...place.boxes)
    else for (const word of changed) words.set(word.at, word.boxes)
  }
  const parts = joined(
    Array.from(words, ([at, boxes]) => ({ at, boxes })),
    // References and formulas between the words of new text are new too.
    rows.every(({ kind }) => kind !== "mixed") ? undefined : 0
  )
  return merged([...parts, ...whole])
}

/** The engine knows of much more in this line than its words. */
const isLarger = ({ boxes, words }: LinePlace) => {
  const width = (all: readonly PageBox[]) =>
    all.reduce((sum, box) => sum + box.width, 0)
  return width(boxes) > 2 * width(words.flatMap(({ boxes }) => boxes))
}

/** Boxes that overlap on a row become one, in the order of the pages. */
function merged(boxes: readonly PageBox[]): PageBox[] {
  const result: PageBox[] = []
  const sorted = [...boxes].sort(
    (a, b) => a.page - b.page || a.y - b.y || a.x - b.x
  )
  for (const box of sorted) {
    const other = result.findIndex(
      (last) =>
        onOneRow(last, box) &&
        box.x <= last.x + last.width + 1 &&
        last.x <= box.x + box.width + 1
    )
    if (other < 0) {
      result.push(box)
      continue
    }
    const last = result[other]!
    const x = Math.min(last.x, box.x)
    const y = Math.min(last.y, box.y)
    result[other] = {
      page: box.page,
      x,
      y,
      width: Math.max(last.x + last.width, box.x + box.width) - x,
      height: Math.max(last.y + last.height, box.y + box.height) - y,
    }
  }
  return result
}

/** Where a picture is shown. A new one can have the name of another file. */
function picturesOf(
  { path, was, before, after }: FileComparison,
  side: Side,
  lines: PageLines
): PageBox[] {
  if (!(side === "after" ? after : before)) return []
  const own = side === "after" ? path : (was ?? path)
  const without = own.replace(/\.[^./]*$/, "")
  const isOwn = (name: string) => {
    const plain = name.trim().replace(/^\.\//, "")
    return [own, without].some(
      (path) => path === plain || path.endsWith(`/${plain}`)
    )
  }
  return [...lines.values()].flatMap((file) =>
    [...file.values()].flatMap(({ pictures, boxes }) =>
      pictures.some(isOwn) ? boxes : []
    )
  )
}

/** The last thing before a change that is on this side, or the next one. */
function nearest(
  { rows }: FileComparison,
  change: string,
  side: Side,
  lines: ReadonlyMap<number, LinePlace> | undefined
): PageBox | null {
  const at = rows?.findIndex((row) => row.change === change) ?? -1
  if (!rows || !lines || at < 0) return null
  const boxOf = (row: DiffRow) => {
    const line = lineOn(row, side)
    return line === null ? undefined : lines.get(line)?.boxes
  }
  for (let i = at - 1; i >= 0; i--) {
    const box = boxOf(rows[i]!)?.at(-1)
    if (box) return box
  }
  for (const row of rows.slice(at)) {
    const box = boxOf(row)?.[0]
    if (box) return box
  }
  return null
}

/** Larger spaces than this, in points, belong to something else. */
const maxSpace = 40

/** One line in the margin for all that is together. */
function barsOf(
  boxes: readonly PageBox[],
  onPages: ReadonlyMap<number, readonly PageBox[]>
): PageMark["bars"] {
  const bars: { page: number; x: number; y: number; height: number }[] = []
  for (const box of boxes) {
    const x = edgeOf(box, onPages.get(box.page) ?? [])
    const last = bars.at(-1)
    const isSame =
      last?.page === box.page &&
      Math.abs(last.x - x) < 1 &&
      box.y - last.y - last.height < maxSpace
    if (last && isSame) {
      last.height = Math.max(last.height, box.y + box.height - last.y)
    } else bars.push({ page: box.page, x, y: box.y, height: box.height })
  }
  return bars
}

/** Where the text around a box begins. */
function edgeOf(box: PageBox, others: readonly PageBox[]): number {
  let x = box.x
  for (const other of others) {
    if (
      other.x < x &&
      Math.abs(other.y - box.y) < 1.5 * maxSpace &&
      other.x + other.width > box.x
    )
      x = other.x
  }
  return x
}

/** Connects a height on the pages with a line of the source, both ways. */
export interface ScrollMap {
  /** Null if nothing of the file is on the pages. */
  placeOf(file: FileId, line: number): PageLocation | null
  /** The line at the top if the pages are there. Null without any text. */
  lineAt(place: PageLocation): { file: FileId; line: number } | null
}

interface Stop {
  file: FileId
  line: number
  page: number
  top: number
  bottom: number
}
const isBelow = (a: Stop, b: Stop) =>
  a.page > b.page || (a.page === b.page && a.top >= b.top - 1)

/**
 * Figures and footnotes are elsewhere than the text around them. Following them
 * would make the other side jump, so each file has only the longest list of
 * lines that go down the pages.
 */
export function makeScrollMap(lines: PageLines): ScrollMap {
  const files = new Map<FileId, Stop[]>()
  for (const [file, places] of lines) {
    const stops = [...places].flatMap(([line, { boxes }]): Stop[] => {
      const [box] = boxes
      if (!box) return []
      const { page, y, height } = box
      return [{ file, line, page, top: y, bottom: y + height }]
    })
    stops.sort((a, b) => a.line - b.line)
    files.set(file, goingDown(stops))
  }
  const all = [...files.values()]
    .flat()
    .sort((a, b) => a.page - b.page || a.top - b.top)
  return {
    placeOf(file, line) {
      const stops = files.get(file) ?? []
      const stop = stops.findLast((stop) => stop.line <= line) ?? stops[0]
      if (!stop) return null
      // What is before the first line, such as the title, is above it.
      if (stop === all[0] && stop.line >= line) return { page: 0, x: 0, y: 0 }
      return { page: stop.page, x: 0, y: Math.max(stop.top - 4, 0) }
    },
    lineAt({ page, y }) {
      const stop =
        all.find((s) => s.page > page || (s.page === page && s.bottom > y)) ??
        all.at(-1)
      return stop ? { file: stop.file, line: stop.line } : null
    },
  }
}

/** The longest list in which each is below the one before. */
function goingDown(stops: readonly Stop[]): Stop[] {
  /** The end of the best list of each length, by index. */
  const ends: number[] = []
  const before: number[] = []
  for (const [i, stop] of stops.entries()) {
    let low = 0
    let high = ends.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (isBelow(stop, stops[ends[middle]!]!)) low = middle + 1
      else high = middle
    }
    before[i] = low > 0 ? ends[low - 1]! : -1
    ends[low] = i
  }
  const result: Stop[] = []
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]!) result.push(stops[i]!)
  return result.reverse()
}

/** The same line in the other state, or the next one that is in both. */
export function otherLine(
  { files }: Comparison,
  file: FileId,
  line: number,
  to: Side
): number {
  const rows = files.find(({ id }) => id === file)?.rows
  if (!rows) return line
  const from = to === "after" ? "before" : "after"
  const start = rows.findIndex((row) => (lineOn(row, from) ?? 0) >= line)
  if (start < 0) return line
  for (const row of rows.slice(start)) {
    const other = lineOn(row, to)
    if (other !== null) return other
  }
  return (
    rows.findLast((row) => lineOn(row, to) !== null)?.[
      to === "after" ? "line" : "lineBefore"
    ] ?? 1
  )
}
