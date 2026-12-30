import type { Edit } from "./align.ts"
import type { Change } from "./types.ts"
import { countWords, FEW_WORDS, isInsideWord, tokenAt } from "./words.ts"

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
  /** The same, without words that may be the same by chance. */
  surelyBefore: Places
  /** From the one after it. */
  after: Places
}

type Undo =
  /** `isWhole` if all is still there that has to go. */
  | { state: "possible"; edit: TextEdit; isWhole: boolean }
  /** Of a stretch that is gone: whether other text is there now. */
  | { state: "gone"; isReplaced: boolean }
  | { state: Exclude<Change["revert"], "possible" | "gone"> }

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

  // Between the nearest characters around it that are still there.
  let left = b0 - 1
  while (left >= 0 && today.after.of(left) === null) left--
  let right = b1
  while (right < after.length && today.after.of(right) === null) right++
  const start = left < 0 ? 0 : today.after.of(left)! + 1
  const end = right < after.length ? today.after.of(right)! : text.length

  const kept = today.after.within(b0, b1)
  if (kept) {
    const { at, count } = kept
    // Spaces at its borders often go with the text beside it. If more than
    // those is missing, there is no saying what should replace the rest.
    const added = after.slice(b0, b1)
    const words = added.trim()
    const first = b0 + (words ? added.indexOf(words) : 0)
    const wanted = (words || added).length
    const isWhole = today.after.within(first, first + wanted)?.count === wanted
    // Other text beside what is left stands for what is not.
    const isReplaced = kept.at !== start || kept.end !== end
    // The words are gone. What is around them now belongs to others too.
    if (!isWhole && !isReplaced && !text.slice(at, kept.end).trim()) {
      return { state: "gone", isReplaced }
    }
    if (
      kept.end - at !== count ||
      (!isWhole && (old || isReplaced)) ||
      isInsideWord(text, at) ||
      isInsideWord(text, kept.end)
    ) {
      return { state: "changed-since" }
    }
    const edit = { at, remove: count, insert: old }
    return { state: "possible", edit, isWhole }
  }

  const back = today.before.within(a0, a1)
  const isBack =
    back !== null &&
    back.count === a1 - a0 &&
    back.end - back.at === back.count &&
    back.at >= start &&
    back.end <= end
  if (isBack || isBetween(old, a0, a1)) return { state: "done" }
  if (b1 > b0) {
    if (old) return { state: "changed-since" }
    return { state: "gone", isReplaced: start !== end }
  }

  // Other text there can be from before too. Then the order was another one.
  // Unless both neighbours of that time are beside each other again.
  const previous = a0 === 0 ? -1 : today.before.of(a0 - 1)
  const next = a1 === before.length ? text.length : today.before.of(a1)
  // Whole lines do not go into the middle of another one.
  const isLines =
    (old.endsWith("\n") && (a0 === 0 || before[a0 - 1] === "\n")) ||
    (old.startsWith("\n") && (before[a1] ?? "\n") === "\n")
  const isAllowed = (at: number) =>
    !isLines || !/[^\n]{2}/.test(text.slice(Math.max(0, at - 1), at + 1))
  const isInside = (at: number | null) =>
    at !== null &&
    (last === next || (start <= at && at <= end && isAllowed(at)))
  const last = previous === null ? null : previous + 1
  /**
   * Text that someone put back can look like other text beside it, so that its
   * characters are not all found. Then it is enough that it stands between what
   * was around it, with nothing in it that the change left.
   */
  function isBetween(old: string, a0: number, a1: number): boolean {
    if (countWords(old) < FEW_WORDS) return false
    let i = a0 - 1
    while (i >= 0 && today.before.of(i) === null) i--
    let k = a1
    while (k < before.length && today.before.of(k) === null) k++
    const from = i < 0 ? 0 : today.before.of(i)! + 1
    const to = k < before.length ? today.before.of(k)! : text.length
    return text
      .slice(Math.max(start, from), Math.min(end, to))
      .includes(old.trim())
  }

  // A neighbour that was put back is found by its text, which can also be
  // somewhere by chance. One that is known for sure is better.
  const isLastSure = a0 === 0 || today.surelyBefore.of(a0 - 1) !== null
  const isNextSure = a1 === before.length || today.surelyBefore.of(a1) !== null
  const places = isNextSure && !isLastSure ? [next, last] : [last, next]
  const at =
    places.find(isInside) ??
    (left === b0 - 1 ? start : right === b1 ? end : null)
  if (
    at === null ||
    (at !== last && at !== next && !isAllowed(at)) ||
    isInsideWord(text, at)
  ) {
    return { state: "changed-since" }
  }
  const edit = { at, remove: 0, insert: old }
  return { state: "possible", edit, isWhole: true }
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

/**
 * Whether these edits, in order, make one word of two. `from` is where each of
 * them was in the text before: what was one word there may be one again.
 */
export function joinsWords(
  text: string,
  edits: readonly (TextEdit & { from: Edit })[],
  before: string
): boolean {
  let result = ""
  const joints: { at: number; from: Edit }[] = []
  // Longer than any word, so that the rest of a long text is not copied.
  const room = 100
  let done = Math.max(0, (edits[0]?.at ?? 0) - room)
  for (const { at, remove, insert, from } of edits) {
    result += text.slice(done, at)
    joints.push({ at: result.length, from })
    result += insert
    joints.push({ at: result.length, from })
    done = at + remove
  }
  result += text.slice(done, done + room)
  return joints.some(({ at, from: { a0, a1 } }) => {
    if (!isInsideWord(result, at)) return false
    const word = tokenAt(result, at)
    return word !== tokenAt(before, a0) && word !== tokenAt(before, a1)
  })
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
