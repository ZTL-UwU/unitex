/**
 * The position arithmetic of the binding. It knows nothing about Monaco, and
 * about Yjs only the shape of a delta.
 *
 * There are two texts: the shared one, and the one in the editor. They differ
 * by the edits that are being held back from the editor. That list is called
 * `held`, and this is always true:
 *
 *     shared text = editor text + held
 */

/** `length` characters at `offset` become `text`. */
export interface Edit {
  readonly offset: number
  readonly length: number
  readonly text: string
}

/**
 * Edits of one text, all with offsets in the text as it was before any of them.
 * They are sorted, and between two of them at least one character stays.
 */
export type Edits = readonly Edit[]

/** Stands for an embedded object. Yjs counts one as a single character. */
export const OBJECT = "\ufffc"

const growth = (edit: Edit) => edit.text.length - edit.length

/** By how much the edits change the length of a text. */
export function totalGrowth(edits: Edits): number {
  return edits.reduce((sum, edit) => sum + growth(edit), 0)
}

/** How much text the edits bring. */
export function textLength(edits: Edits): number {
  return edits.reduce((sum, { text }) => sum + text.length, 0)
}

/** Adds an edit at the end of a list. One that touches the last joins it. */
function push(list: Edit[], edit: Edit): void {
  if (edit.length === 0 && edit.text === "") return
  const last = list.at(-1)
  if (last && last.offset + last.length === edit.offset) {
    list[list.length - 1] = {
      offset: last.offset,
      length: last.length + edit.length,
      text: last.text + edit.text,
    }
  } else list.push(edit)
}

/** What Yjs reports for a text. Formatting is ignored. */
export function fromDelta(
  delta: readonly { retain?: number; delete?: number; insert?: unknown }[]
): Edits {
  const edits: Edit[] = []
  let offset = 0
  for (const { retain, delete: deleted, insert } of delta) {
    if (retain !== undefined) offset += retain
    else if (deleted !== undefined) {
      push(edits, { offset, length: deleted, text: "" })
      offset += deleted
    } else {
      const text = typeof insert === "string" ? insert : OBJECT
      push(edits, { offset, length: 0, text })
    }
  }
  return edits
}

/**
 * The shared text changed by `later`, whose offsets are in the shared text
 * before that change. Returns the new `held`.
 */
export function hold(held: Edits, later: Edits): Edits {
  if (held.length === 0) return later
  // From the back, so that the offsets of the remaining ones stay right.
  return later.reduceRight(holdOne, held)
}

function holdOne(held: Edits, { offset, length, text }: Edit): Edits {
  const result: Edit[] = []
  let from = offset
  let to = offset + length
  /** From an offset in the editor to the same place in the shared text. */
  let shift = 0
  let i = 0
  for (; i < held.length; i++) {
    const edit = held[i]!
    if (edit.offset + shift + edit.text.length >= offset) break
    result.push(edit)
    shift += growth(edit)
  }
  const shiftBefore = shift
  // Held edits that the new one overlaps or touches become part of it.
  for (; i < held.length && held[i]!.offset + shift <= offset + length; i++) {
    const edit = held[i]!
    const start = edit.offset + shift
    const kept = (a: number, b?: number) =>
      edit.text.slice(Math.max(0, a), b && Math.max(0, b))
    if (start < offset) text = kept(0, offset - start) + text
    text += kept(offset + length - start)
    from = Math.min(from, start)
    to = Math.max(to, start + edit.text.length)
    shift += growth(edit)
  }
  push(result, {
    offset: from - shiftBefore,
    length: to - shift - (from - shiftBefore),
    text,
  })
  return [...result, ...held.slice(i)]
}

/**
 * The user changed the editor's text. Returns the new `held`, and the same
 * change for the shared text. That is several edits if held text sits inside
 * the range the user replaced, because the held text stays.
 *
 * Held text at exactly the same offset goes after text that is only inserted,
 * as it must not push the caret along. It goes before text that replaces
 * something: it was put before the old text, and an input method replaces its
 * text at every step.
 */
export function rebase(
  held: Edits,
  { offset, length, text }: Edit
): { held: Edits; shared: Edits } {
  const end = offset + length
  const next: Edit[] = []
  const shared: Edit[] = []
  /** Where we are in the shared text. */
  let place = offset
  let i = 0
  for (; i < held.length; i++) {
    const edit = held[i]!
    const editEnd = edit.offset + edit.length
    if (editEnd > offset) break
    if (editEnd === offset && edit.length === 0) break
    next.push(edit)
    place += growth(edit)
  }
  let rest = held.slice(i)
  // The change starts inside a range whose deletion is held, or replaces from
  // where one starts. Divide that edit, so that its text goes first.
  const [first] = rest
  if (first && (length > 0 ? first.offset <= offset : first.offset < offset)) {
    const before = { ...first, length: offset - first.offset }
    push(next, before)
    place += growth(before)
    const after = { offset, length: first.length - before.length, text: "" }
    rest = [after, ...rest.slice(1)]
  }

  push(shared, { offset: place, length: 0, text })
  /** Up to here, the range in the editor is done. */
  let done = offset
  const skipTo = (to: number) => {
    push(shared, { offset: place, length: to - done, text: "" })
    place += to - done
    done = to
  }
  for (const edit of rest) {
    const editEnd = edit.offset + edit.length
    if (edit.offset >= end) {
      push(next, { ...edit, offset: edit.offset + text.length - length })
      continue
    }
    skipTo(edit.offset)
    // Characters in both deletions are already gone from the shared text.
    done = Math.min(editEnd, end)
    place += edit.text.length
    push(next, {
      offset: offset + text.length,
      length: Math.max(0, editEnd - end),
      text: edit.text,
    })
  }
  if (done < end) skipTo(end)
  return { held: next, shared }
}

/**
 * On which side of new text a caret goes that is exactly where the text comes,
 * or inside a range that it replaces. `near` is like `before`, but keeps its
 * distance from the start of a replaced range.
 */
export type Side = "before" | "after" | "near"

/** Where an offset ends up after the edits. */
export function move(edits: Edits, offset: number, side: Side): number {
  let shift = 0
  for (const edit of edits) {
    const inside = offset - edit.offset
    if (inside < 0 || (inside === 0 && side !== "after")) break
    if (inside < edit.length) {
      const { length } = edit.text
      if (side === "near") return edit.offset + shift + Math.min(inside, length)
      return edit.offset + shift + (side === "after" ? length : 0)
    }
    shift += growth(edit)
  }
  return offset + shift
}

/** The reverse of `move`: from the text after the edits to the one before. */
export function moveBack(edits: Edits, offset: number): number {
  let shift = 0
  for (const edit of edits) {
    const start = edit.offset + shift
    if (offset <= start) break
    if (offset <= start + edit.text.length) return edit.offset
    shift += growth(edit)
  }
  return offset - shift
}

/** The text after the edits. */
export function apply(edits: Edits, text: string): string {
  let after = ""
  let from = 0
  for (const edit of edits) {
    after += text.slice(from, edit.offset) + edit.text
    from = edit.offset + edit.length
  }
  return after + text.slice(from)
}

/**
 * The text as it was before the edits. Nobody knows any more what they deleted,
 * so that becomes NUL characters, which differ from whatever it was.
 */
export function takeBack(edits: Edits, text: string): string {
  let before = ""
  let from = 0
  for (const edit of edits) {
    const to = from + edit.offset - before.length
    before += text.slice(from, to) + "\0".repeat(edit.length)
    from = to + edit.text.length
  }
  return before + text.slice(from)
}

/** Divides `held` into the edits that have to stay, and the others. */
export function release(
  held: Edits,
  stays: (edit: Edit) => boolean
): { released: Edits; held: Edits } {
  const released: Edit[] = []
  const kept: Edit[] = []
  let shift = 0
  for (const edit of held) {
    if (stays(edit)) kept.push({ ...edit, offset: edit.offset + shift })
    else {
      released.push(edit)
      shift += growth(edit)
    }
  }
  return { released, held: kept }
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** Whether `offset` is between the two halves of one character, like an emoji. */
function splitsPair(text: string, offset: number): boolean {
  return isHigh(text.charCodeAt(offset - 1)) && isLow(text.charCodeAt(offset))
}

/** This many equal characters in a row are taken for the same text. */
const SAME = 8
/** How far to look for them: characters that go and that come, together. */
const FARTHEST = 250

/**
 * Edits that turn `from` into `to`. They are not always the fewest, but small
 * and in the right places after many small changes, like those of Replace All.
 * Then what others have in between stays there. No character is divided.
 */
export function difference(from: string, to: string): Edits {
  const lines = from.split("\n")
  const newLines = to.split("\n")
  if (lines.length !== newLines.length) return compare(from, to, 0)
  // Each line became the one with the same number. This also holds if every
  // line has changed, as when the whole text is indented.
  let offset = 0
  return lines.flatMap((line, i) => {
    const edits = compare(line, newLines[i]!, offset)
    offset += line.length + 1
    return edits
  })
}

/** Goes through both texts and, where they differ, looks for what is next. */
function compare(from: string, to: string, offset: number): Edits {
  if (from === to) return []
  const edits: Edit[] = []
  let i = 0
  let j = 0
  while (i < from.length || j < to.length) {
    while (i < from.length && from[i] === to[j]) {
      i++
      j++
    }
    if (splitsPair(from, i) || splitsPair(to, j)) {
      i--
      j--
    }
    const [length, added] = nextSame(from, i, to, j)
    push(edits, {
      offset: offset + i,
      length,
      text: to.slice(j, j + added),
    })
    i += length
    j += added
  }
  return edits
}

/** How much to leave out in each text to get to where they are the same. */
function nextSame(
  from: string,
  i: number,
  to: string,
  j: number
): [number, number] {
  const left = from.length - i
  const right = to.length - j
  for (let sum = 1; sum <= Math.min(FARTHEST, left + right); sum++) {
    for (let a = Math.max(0, sum - right); a <= Math.min(sum, left); a++) {
      if (areSame(from, i + a, to, j + sum - a)) return [a, sum - a]
    }
  }
  // Nothing. So all the rest, but not the end if that is the same.
  let end = 0
  while (end < Math.min(left, right) && from.at(-1 - end) === to.at(-1 - end)) {
    end++
  }
  if (splitsPair(from, from.length - end) || splitsPair(to, to.length - end)) {
    end--
  }
  return [left - end, right - end]
}

function areSame(from: string, i: number, to: string, j: number): boolean {
  for (let k = 0; k < SAME; k++) {
    // Also at the end of a text, as NaN is not equal to itself.
    if (from.charCodeAt(i + k) !== to.charCodeAt(j + k)) return false
  }
  return !isLow(from.charCodeAt(i))
}

/** Half of a character becomes U+FFFD, as Yjs sends it to everyone else. */
export function replaceLoneHalves(text: string): string {
  return text.replace(/\p{Cs}/gu, "\ufffd")
}
