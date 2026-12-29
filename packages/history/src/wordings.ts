import { align } from "./align.ts"
import {
  authorsOf,
  findEarlier,
  timesOf,
  workIn,
  type Pair,
} from "./changes.ts"
import type { Author, Moment, Piece } from "./types.ts"
import { isThere, sidesAt, type Run, type Side } from "./weave.ts"
import { hasSameWords } from "./words.ts"

/** A stretch of a weave, with what was in it at any time. */
export type Passage = readonly Run[]

type Stretch = [start: number, end: number]

interface Point {
  index: number
  offset: number
}

/**
 * The runs of whole lines around a stretch of the later text of a pair, with
 * what was deleted in them. `before` is a stretch of the earlier text.
 */
export function passageOf(
  pair: Pair,
  [start, end]: Stretch,
  before?: Stretch
): Passage {
  const { runs } = pair
  const points: { first: Point[]; last: Point[] } = { first: [], last: [] }
  const add = (side: Side, ...[start, end]: Stretch) => {
    const parts = side.runsIn(start, end)
    const first = parts[0]
    const last = parts.at(-1)
    if (!first || !last) return
    points.first.push({ index: runs.indexOf(first.run), offset: first.from })
    points.last.push({ index: runs.indexOf(last.run), offset: last.to })
  }
  add(pair.b, start, end)
  if (before && pair.isOne) add(pair.a, ...before)
  const inOrder = (x: Point, y: Point) =>
    x.index - y.index || x.offset - y.offset
  let first = points.first.sort(inOrder)[0]
  let last = points.last.sort(inOrder).at(-1)
  if (!first || !last) return []

  // Its first and last words can have replaced others in the same lines.
  const isGone = (run: Run | undefined) =>
    run !== undefined && !isThere(run, pair.to) && !isThere(run, Infinity)
  while (first.offset === 0 && isGone(runs[first.index - 1])) {
    const index: number = first.index - 1
    const { text }: Run = runs[index]!
    first = { index, offset: text.lastIndexOf("\n") + 1 }
    if (first.offset === text.length) {
      first = { index: index + 1, offset: 0 }
      break
    }
  }
  while (
    last.offset === runs[last.index]!.text.length &&
    isGone(runs[last.index + 1])
  ) {
    const index: number = last.index + 1
    const { text }: Run = runs[index]!
    const lineEnd = text.indexOf("\n")
    if (lineEnd === 0) break
    last = { index, offset: lineEnd < 0 ? text.length : lineEnd }
  }
  // It can have been deleted and put back.
  const earlier = findEarlier(pair, { a0: 0, a1: 0, b0: start, b1: end })
  if (earlier && earlier.last >= 0) {
    if (earlier.first < first.index) first = { index: earlier.first, offset: 0 }
    if (earlier.last > last.index) {
      last = {
        index: earlier.last,
        offset: runs[earlier.last]!.text.length,
      }
    }
  }

  const passage = runs.slice(first.index, last.index + 1)
  return passage.map((run, i) => {
    const from = i === 0 ? first.offset : 0
    const to = i === passage.length - 1 ? last.offset : run.text.length
    return from === 0 && to === run.text.length
      ? run
      : { ...run, clock: run.clock + from, text: run.text.slice(from, to) }
  })
}

/** What became of a passage between two moments. Null if nothing did. */
export function wordingOf(
  passage: Passage,
  a: Moment,
  b: Moment,
  otherwise: Pair["otherwise"]
): {
  pieces: Piece[]
  authors: Author[]
  at: number
  /** It has other words, and not only other line breaks. */
  isOther: boolean
  isNew: boolean
} | null {
  const sides = sidesAt(passage, a, b)
  const before = sides.a.text
  const after = sides.b.text
  const edits = align(before, after, sides.blocks)
  if (edits.length === 0) return null
  const pair: Pair = {
    a: sides.a,
    b: sides.b,
    from: a,
    to: b,
    isOne: true,
    runs: passage,
    otherwise,
  }
  const work = workIn(pair, edits)
  if (work.length === 0) work.push({ source: otherwise, size: 0 })
  const pieces: Piece[] = []
  const add = (text: string, state: Piece["state"]) => {
    if (text) pieces.push({ text, state })
  }
  let done = 0
  for (const { a0, a1, b0, b1 } of edits) {
    add(after.slice(done, b0), "same")
    add(before.slice(a0, a1), "removed")
    add(after.slice(b0, b1), "added")
    done = b1
  }
  add(after.slice(done), "same")
  return {
    pieces,
    authors: authorsOf(work),
    at: timesOf(work.map(({ source }) => source)).end,
    isOther: !hasSameWords(before, after),
    isNew: before.trim() === "",
  }
}
