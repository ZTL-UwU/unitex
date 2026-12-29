import type { Edit } from "./align.ts"
import type { Change } from "./types.ts"
import { isInsideToken } from "./words.ts"

/** An edit in today's text. */
export interface TextEdit {
  at: number
  remove: number
  insert: string
}

/** Says where characters of an earlier text are in today's. */
export class Places {
  private readonly edits: readonly Edit[]

  constructor(edits: readonly Edit[]) {
    this.edits = edits
  }

  /** Null if the character is not there any more. */
  of(at: number): number | null {
    let low = 0
    let high = this.edits.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.edits[middle]!.a0 <= at) low = middle + 1
      else high = middle
    }
    const before = this.edits[low - 1]
    if (!before) return at
    return at < before.a1 ? null : at + before.b1 - before.a1
  }

  /** From the first to the last character of a stretch that is still there. */
  within(
    start: number,
    end: number
  ): { at: number; end: number; count: number } | null {
    let found: { at: number; end: number; count: number } | null = null
    for (let i = start; i < end; i++) {
      const place = this.of(i)
      if (place === null) continue
      found ??= { at: place, end: place, count: 0 }
      found.end = place + 1
      found.count++
    }
    return found
  }
}

/** Today's text of a file, and where in it the text of two moments is. */
export interface Today {
  text: string
  /** From the text before a change. */
  before: Places
  /** From the one after it. */
  after: Places
}

type Undo =
  | { state: "possible"; edit: TextEdit }
  | { state: Exclude<Change["revert"], "possible"> }

/**
 * What it takes to bring one stretch back to how it was before a change. Only
 * where today's text is still as that change left it, and never by a guess.
 */
export function undoOne(
  { a0, a1, b0, b1 }: Edit,
  before: string,
  after: string,
  today: Today
): Undo {
  const old = before.slice(a0, a1)
  const { text } = today

  const kept = today.after.within(b0, b1)
  if (kept) {
    const { at, end, count } = kept
    // If only some of it is left, there is no saying what should replace it.
    const isWhole = count === b1 - b0
    const isCut =
      !isWhole && (isInsideToken(text, at) || isInsideToken(text, end))
    if (end - at !== count || (old && !isWhole) || isCut) {
      return { state: "changed-since" }
    }
    return { state: "possible", edit: { at, remove: count, insert: old } }
  }

  // It was between the nearest characters that are still there.
  let left = b0 - 1
  while (left >= 0 && today.after.of(left) === null) left--
  let right = b1
  while (right < after.length && today.after.of(right) === null) right++
  const start = left < 0 ? 0 : today.after.of(left)! + 1
  const end = right < after.length ? today.after.of(right)! : text.length

  const back = today.before.within(a0, a1)
  const isBack =
    back !== null &&
    back.count === a1 - a0 &&
    back.end - back.at === back.count &&
    back.at >= start &&
    back.end <= end
  if (isBack) return { state: "done" }
  if (b1 > b0) return { state: old ? "changed-since" : "gone" }

  // Other text there can be from before too. Then the order was another one.
  // Unless both neighbours of that time are beside each other again.
  const previous = a0 === 0 ? -1 : today.before.of(a0 - 1)
  const next = a1 === before.length ? text.length : today.before.of(a1)
  const isInside = (at: number | null) =>
    at !== null && ((start <= at && at <= end) || last === next)
  const last = previous === null ? null : previous + 1
  const at = isInside(last)
    ? last
    : isInside(next)
      ? next
      : left === b0 - 1
        ? start
        : right === b1
          ? end
          : null
  if (at === null) return { state: "changed-since" }
  return { state: "possible", edit: { at, remove: 0, insert: old } }
}

/** Leaves alone what both have at the start and the end. */
export function shortest(
  { at, remove, insert }: TextEdit,
  text: string
): TextEdit {
  const old = text.slice(at, at + remove)
  const shorter = Math.min(old.length, insert.length)
  let start = 0
  while (start < shorter && old[start] === insert[start]) start++
  let end = 0
  while (end < shorter - start && old.at(-1 - end) === insert.at(-1 - end)) {
    end++
  }
  // Half a surrogate pair would become U+FFFD.
  if (/[\ud800-\udbff]/.test(old[start - 1] ?? "")) start--
  if (end > 0 && /[\udc00-\udfff]/.test(old.at(-end)!)) end--
  return {
    at: at + start,
    remove: old.length - start - end,
    insert: insert.slice(start, insert.length - end),
  }
}

/** One answer for all stretches of a change. */
export function together(states: readonly Undo["state"][]): Undo["state"] {
  for (const state of [
    "file-gone",
    "changed-since",
    "possible",
    "done",
  ] as const) {
    if (states.includes(state)) return state
  }
  return "gone"
}
