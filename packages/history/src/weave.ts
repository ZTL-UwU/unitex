import * as Y from "yjs"

import type { Block } from "./align.ts"
import type { ClockRanges } from "./ranges.ts"
import type { Author, Moment } from "./types.ts"

/** Who did something and when, from a `HistoryPart`. */
export interface Source {
  /** The end of its window. */
  seq: Moment
  start: number
  end: number
  user: Author
}

/** Who wrote each character, and who deleted it, by client. */
export interface Record {
  sources: readonly Source[]
  inserted: ReadonlyMap<number, ClockRanges>
  deleted: ReadonlyMap<number, ClockRanges>
}

/** Text that came at one moment, by one client, and went at one moment. */
export interface Run {
  text: string
  /** It is there from this moment on, and until before the other one. */
  from: Moment
  to: Moment
  by: Source
  goneBy: Source | null
  client: number
  clock: number
}

/**
 * All text that a `Y.Text` ever had, in its order. What was never there at the
 * end of a window is left out.
 */
export interface Weave {
  runs: readonly Run[]
  /** When it changed, in order. */
  moments: readonly Moment[]
  /** Objects between the characters. Such a text is not valid. */
  objects: readonly { from: Moment; to: Moment }[]
  /** The highest index of a source in here. */
  last: number
}

export const isThere = (
  { from, to }: { from: Moment; to: Moment },
  moment: Moment
) => from <= moment && moment < to

export function weaveOf(type: Y.Text, record: Record): Weave {
  const runs: Run[] = []
  const objects: { from: Moment; to: Moment }[] = []
  const moments = new Set<Moment>()
  let last = -1
  for (let item = type._start; item; item = item.right) {
    const { content, id } = item
    const text = content instanceof Y.ContentString ? content.str : null
    // The text of `ContentDeleted` is unknown. Formats take no room.
    if (text === null && !item.countable) continue
    if (content instanceof Y.ContentDeleted) continue
    for (const stretch of stretchesOf(item, record)) {
      const { start, end, by, goneBy } = stretch
      last = Math.max(last, by, goneBy ?? -1)
      const from = record.sources[by]!.seq
      const to = goneBy === null ? Infinity : record.sources[goneBy]!.seq
      if (to <= from) continue
      moments.add(from)
      if (to < Infinity) moments.add(to)
      if (text === null) objects.push({ from, to })
      else {
        runs.push({
          text: text.slice(start - id.clock, end - id.clock),
          from,
          to,
          by: record.sources[by]!,
          goneBy: goneBy === null ? null : record.sources[goneBy]!,
          client: id.client,
          clock: start,
        })
      }
    }
  }
  return { runs, moments: sorted(moments), objects, last }
}

/** Divides an item by who wrote and deleted it. Indexes into the sources. */
export function* stretchesOf(
  { id: { client, clock }, length, deleted }: Y.Item,
  record: Record
): Generator<{
  start: number
  end: number
  by: number
  goneBy: number | null
}> {
  const inserted = record.inserted.get(client)
  if (!inserted) return
  const deletions = deleted ? record.deleted.get(client) : undefined
  for (const [from, to, by] of inserted.slices(clock, clock + length)) {
    if (by === undefined) continue
    if (!deletions) {
      yield { start: from, end: to, by, goneBy: null }
      continue
    }
    // Without a deletion of its own it went with what it was in.
    for (const [start, end, goneBy = null] of deletions.slices(from, to)) {
      yield { start, end, by, goneBy }
    }
  }
}

export const sorted = (moments: Iterable<Moment>) =>
  Array.from(moments).sort((a, b) => a - b)

/** The last of these moments that is not after `moment`. */
export function lastUntil(
  moments: readonly Moment[],
  moment: Moment
): Moment | null {
  let low = 0
  let high = moments.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (moments[middle]! <= moment) low = middle + 1
    else high = middle
  }
  return low > 0 ? moments[low - 1]! : null
}

/** Whether something is different at `b` from `a`. */
export const changesBetween = (
  moments: readonly Moment[],
  a: Moment,
  b: Moment
) => lastUntil(moments, a) !== lastUntil(moments, b)

/** The text at one moment, and whose it is. */
export class Side {
  readonly text: string
  readonly runs: readonly Run[]
  readonly starts: readonly number[]

  constructor(runs: readonly Run[], starts: readonly number[]) {
    this.runs = runs
    this.starts = starts
    this.text = runs.map(({ text }) => text).join("")
  }

  /** The runs in a stretch, and where in them it begins and ends. */
  runsIn(start: number, end: number): { run: Run; from: number; to: number }[] {
    const found: { run: Run; from: number; to: number }[] = []
    if (start >= end) return found
    let low = 0
    let high = this.starts.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.starts[middle]! <= start) low = middle + 1
      else high = middle
    }
    for (let i = Math.max(0, low - 1); i < this.runs.length; i++) {
      const run = this.runs[i]!
      const at = this.starts[i]!
      if (at >= end) break
      const from = Math.max(start, at) - at
      const to = Math.min(end, at + run.text.length) - at
      if (to > from) found.push({ run, from, to })
    }
    return found
  }
}

/**
 * What two sides share, by who wrote it when. For sides of one weave
 * `sidesAt` is faster, but this also takes one from before the weave grew.
 */
export function sharedBlocks(a: Side, b: Side): Block[] {
  const byClient = new Map<number, { run: Run; at: number }[]>()
  for (const [i, run] of b.runs.entries()) {
    const own = byClient.get(run.client)
    const place = { run, at: b.starts[i]! }
    if (own) own.push(place)
    else byClient.set(run.client, [place])
  }
  for (const own of byClient.values()) {
    own.sort((x, y) => x.run.clock - y.run.clock)
  }
  const blocks: Block[] = []
  for (const [i, { client, clock, text }] of a.runs.entries()) {
    const own = byClient.get(client) ?? []
    const at = a.starts[i]! - clock
    let low = 0
    let high = own.length
    while (low < high) {
      const middle = (low + high) >> 1
      const { run } = own[middle]!
      if (run.clock + run.text.length <= clock) low = middle + 1
      else high = middle
    }
    for (let k = low; k < own.length; k++) {
      const { run, at: place } = own[k]!
      const start = Math.max(clock, run.clock)
      const end = Math.min(clock + text.length, run.clock + run.text.length)
      if (start >= end) break
      blocks.push({
        a: at + start,
        b: place + start - run.clock,
        length: end - start,
      })
    }
  }
  return blocks
}

export function sideAt(runs: readonly Run[], moment: Moment): Side {
  return sidesAt(runs, moment, moment).a
}

/** Both texts, and the characters that they share. */
export function sidesAt(
  runs: readonly Run[],
  a: Moment,
  b: Moment
): { a: Side; b: Side; blocks: Block[] } {
  const sides = [a, b].map((moment) => ({
    moment,
    runs: [] as Run[],
    starts: [] as number[],
    length: 0,
  }))
  const [left, right] = sides as [(typeof sides)[0], (typeof sides)[0]]
  const blocks: Block[] = []
  for (const run of runs) {
    const { length } = run.text
    const isLeft = isThere(run, a)
    const isRight = isThere(run, b)
    if (isLeft && isRight) {
      const last = blocks.at(-1)
      if (
        last &&
        last.a + last.length === left.length &&
        last.b + last.length === right.length
      ) {
        last.length += length
      } else blocks.push({ a: left.length, b: right.length, length })
    }
    for (const [side, isIn] of [
      [left, isLeft],
      [right, isRight],
    ] as const) {
      if (!isIn) continue
      side.runs.push(run)
      side.starts.push(side.length)
      side.length += length
    }
  }
  return {
    a: new Side(left.runs, left.starts),
    b: new Side(right.runs, right.starts),
    blocks,
  }
}
