import type { Edit } from "./align.ts"
import { commentMark, commentStart } from "./places.ts"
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

  /** The other way round. Null if today's character was not there. */
  from(place: number): number | null {
    let low = 0
    let high = this.edits.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.edits[middle]!.b0 <= place) low = middle + 1
      else high = middle
    }
    const before = this.edits[low - 1]
    if (!before) return place
    return place < before.b1 ? null : place + before.a1 - before.b1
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

/** A file before a change and after it. Its path says what is a comment. */
export interface Sides {
  before: { path: string; text: string }
  after: { path: string; text: string }
}

/** Today's text of a file, and where in it the text of two moments is. */
export interface Today {
  /** Which says what begins a comment. */
  path: string
  text: string
  /** From the text before a change. */
  before: Places
  /** The same, without words that may be the same by chance. */
  surelyBefore: Places
  /** From the one after it. */
  after: Places
}

/** Whether the text to insert is there already, apart from spaces. */
export function isBeside(text: string, { at, insert }: TextEdit): boolean {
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
  /** The nearest one with ink that is still there, as a place in `text`. */
  function nearest(places: Places, of: string, at: number, by: 1 | -1) {
    while (places.of(at) === null || !of[at]?.trim()) {
      if (of[at] === undefined) return null
      at += by
    }
    return places.of(at)
  }
  /**
   * Text that someone put back can look like other text beside it, so that its
   * characters are not all found. Then it is enough that it stands between what
   * was around it, with nothing in it that the change left.
   */
  function isBetween(old: string, a0: number, a1: number): boolean {
    if (countWords(old) < FEW_WORDS) return false
    // It can also be on the other side of the line break beside its place.
    const from = Math.max(
      nearest(today.before, before, a0 - 1, -1) ?? -1,
      nearest(today.after, after, b0 - 1, -1) ?? -1
    )
    const to = Math.min(
      nearest(today.before, before, a1, 1) ?? text.length,
      nearest(today.after, after, b1, 1) ?? text.length
    )
    return text.slice(from + 1, to).includes(old.trim())
  }
  /**
   * The same for a few words, which can be there by chance: only as a line of
   * their own, and as often as before.
   */
  function isLineBack(): boolean {
    if (!isLines) return false
    const wanted = old.trim()
    const from = nearest(today.after, after, b0 - 1, -1)
    const to = nearest(today.after, after, b1, 1)
    const then = from === null ? 0 : today.before.from(from)
    const thenTo = to === null ? before.length : today.before.from(to)
    if (!wanted || then === null || thenTo === null) return false
    const count = (part: string) =>
      part.split("\n").filter((line) => line.trim() === wanted).length
    const now = count(text.slice(from ?? 0, to ?? text.length))
    return now > 0 && now >= count(before.slice(then, thenTo))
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
  // A few words can be there by chance, but not right where they were.
  // Unless the same words were there twice.
  const around = () => before.slice(0, a0) + before.slice(a1)
  if (
    isLineBack() ||
    (isBeside(text, edit) &&
      !isBeside(after, { ...edit, at: b0 }) &&
      !isBeside(around(), { ...edit, at: a0 }))
  ) {
    return { state: "done" }
  }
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

/** An edit, and where it was in the texts before and after the change. */
export interface Undoing extends TextEdit {
  from: Edit
}

const startOfLine = (text: string, at: number) =>
  // From -1 on, it would look at the first character.
  at > 0 ? text.lastIndexOf("\n", at - 1) + 1 : 0
function endOfLine(text: string, at: number): number {
  const end = text.indexOf("\n", at)
  return end < 0 ? text.length : end
}

/** The last character with ink before `at` in its line, or null. */
function inkBefore(text: string, at: number): number | null {
  const start = startOfLine(text, at)
  const line = text.slice(start, at).trimEnd()
  return line ? start + line.length - 1 : null
}

/** The first one from `at` on. */
function inkFrom(text: string, at: number): number | null {
  const line = text.slice(at, endOfLine(text, at))
  return line.trim() ? at + line.length - line.trimStart().length : null
}

/** Nothing, a space or a line break. */
const gapOf = (text: string) => (text.includes("\n") ? "\n" : text && " ")

/**
 * Edits with only a gap between them, in both texts, are one. Null if what
 * comes back on both sides of it had another one between: a line break that is
 * gone would join them.
 */
function withoutGaps(
  text: string,
  edits: readonly Undoing[],
  before: string
): Undoing[] | null {
  const joined: Undoing[] = []
  for (const edit of edits) {
    const last = joined.at(-1)
    const between = last && text.slice(last.at + last.remove, edit.at)
    const old = last && before.slice(last.from.a1, edit.from.a0)
    if (!last || between!.trim() || old!.trim()) {
      joined.push({ ...edit, from: { ...edit.from } })
      continue
    }
    if (gapOf(between!) !== gapOf(old!)) {
      if (last.insert.trim() && edit.insert.trim()) return null
    }
    last.insert += between + edit.insert
    last.remove = edit.at + edit.remove - last.at
    last.from.a1 = edit.from.a1
    last.from.b1 = edit.from.b1
  }
  return joined
}

/**
 * Whether these edits, in order, would bring text together that does not belong
 * together. At each of their borders, the words and lines that come out have to
 * be there now or have been there before the change:
 * - no word is made of two,
 * - no line is joined to another one, and text only comes back into a line
 *   beside what it stood beside, or instead of what took its place.
 * And no text gets into a comment or out of one, see `changesComments`.
 */
export function joinsOthers(
  all: readonly Undoing[],
  sides: Sides,
  today: Today
): boolean {
  if (all.length === 0) return false
  const before = sides.before.text
  const { text } = today
  const edits = withoutGaps(text, all, before)
  if (!edits) return true
  // Only the lines with edits in them.
  let done = startOfLine(text, edits[0]!.at)
  const last = edits.at(-1)!
  let result = ""
  const borders: { start: number; end: number; edit: Undoing }[] = []
  for (const edit of edits) {
    result += text.slice(done, edit.at)
    const start = result.length
    result += edit.insert
    borders.push({ start, end: result.length, edit })
    done = edit.at + edit.remove
  }
  result += text.slice(done, endOfLine(text, last.at + last.remove))

  const isNewWord = (at: number, { a0, a1 }: Edit) => {
    if (!isInsideWord(result, at)) return false
    const word = tokenAt(result, at)
    return word !== tokenAt(before, a0) && word !== tokenAt(before, a1)
  }
  if (changesComments(all, sides, today, result)) return true

  return borders.some(({ start, end, edit }) => {
    const { at, remove, insert, from } = edit
    if (isNewWord(start, from) || isNewWord(end, from)) return true

    const removed = text.slice(at, at + remove)
    const left = inkBefore(text, at)
    const right = inkFrom(text, at + remove)
    /**
     * Whether what is beside it in its line was beside it before. What was
     * between them can be gone, but then words that are the same by chance do
     * not count.
     */
    const isSame = (
      ink: number | null,
      next: (ink: number) => number | null,
      wanted: number | null
    ) => {
      if (ink === null || wanted === null) return false
      if (today.before.of(ink) === wanted) return true
      const { surelyBefore } = today
      let at: number | null = ink
      while (at !== null && surelyBefore.of(at) === null) at = next(at)
      return at !== null && surelyBefore.of(at) === wanted
    }
    const isLeftSame = () =>
      isSame(inkBefore(before, from.a0), (at) => inkBefore(before, at), left)
    const isRightSame = () =>
      isSame(inkFrom(before, from.a1), (at) => inkFrom(before, at + 1), right)

    const [first = "", ...more] = insert.split("\n")
    const isOneLine = more.length === 0
    const removedLines = removed.split("\n")
    if (left !== null && right !== null && isOneLine) {
      const isJoined = removedLines.length > 1
      if (isJoined && !(isLeftSame() && isRightSame())) return true
    }
    if (left !== null && first.trim() && !removedLines[0]!.trim()) {
      if (!isLeftSame() && !(isOneLine && isRightSame())) return true
    }
    const final = more.at(-1) ?? first
    if (right !== null && final.trim() && !removedLines.at(-1)!.trim()) {
      if (!isRightSame() && !(isOneLine && isLeftSame())) return true
    }
    return false
  })
}

/**
 * Says where the comment begins in the line of a character, or where the line
 * ends without one. Reads each line once, if asked in order.
 */
function commentsOf(path: string, text: string): (at: number) => number {
  let start = 0
  let end = -1
  let mark = 0
  return (at) => {
    if (at < start || at > end) {
      start = startOfLine(text, at)
      end = endOfLine(text, at)
      mark = start + commentStart(path, text.slice(start, end))
    }
    return mark
  }
}

/**
 * Whether these edits would bring text into a comment or out of one that it has
 * nothing to do with. Asks each character of their lines:
 * - what comes back has to be in a comment if it was in one before the change,
 *   and only then,
 * - what stays has to stay in a comment or outside, unless the change itself
 *   brought it there: it was the other way before, and no more after it. If
 *   someone did that later, it stays.
 * `result` are the lines with the edits, as they would be.
 */
function changesComments(
  edits: readonly Undoing[],
  sides: Sides,
  today: Today,
  result: string
): boolean {
  const { path, text } = today
  const before = sides.before.text
  // Then all of it is as it was.
  const { from: first } = edits[0]!
  const { from: last, at, remove } = edits.at(-1)!
  const start = startOfLine(before, first.a0)
  const isSameMark = commentMark(path) === commentMark(sides.before.path)
  const lines = before.slice(start, endOfLine(before, last.a1))
  if (isSameMark && result === lines) return false

  const markIn = commentsOf(path, text)
  const markInResult = commentsOf(path, result)
  const markBefore = commentsOf(sides.before.path, before)
  const markAfter = commentsOf(sides.after.path, sides.after.text)
  const isAsBefore = (at: number, willBe: boolean) => {
    const old = today.before.from(at)
    if (old === null || old >= markBefore(old) !== willBe) return false
    const then = today.after.from(at)
    return then !== null && then >= markAfter(then) !== willBe
  }

  let now = startOfLine(text, edits[0]!.at)
  let place = 0
  const isStayWrong = (end: number) => {
    while (now < end) {
      // Only what is between the old mark and the new one can be wrong.
      const stop = Math.min(end, endOfLine(text, now) + 1)
      const mark = markIn(now) - now
      const willBe = markInResult(place) - place
      const until = Math.min(stop - now, Math.max(mark, willBe))
      for (let i = Math.max(0, Math.min(mark, willBe)); i < until; i++) {
        if (!text[now + i]!.trim()) continue
        if (!isAsBefore(now + i, i >= willBe)) return true
      }
      place += stop - now
      now = stop
    }
    return false
  }
  for (const edit of edits) {
    if (isStayWrong(edit.at)) return true
    const { insert, from } = edit
    for (let i = 0; i < insert.length; i++, place++) {
      if (!insert[i]!.trim()) continue
      const old = from.a0 + i
      if (old >= markBefore(old) !== place >= markInResult(place)) return true
    }
    now += edit.remove
  }
  return isStayWrong(endOfLine(text, at + remove))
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
