import {
  countWords,
  FEW_WORDS,
  hasSameWords,
  hasWords,
  isInsidePair,
  isInsideToken,
  isSpace,
  tokensOf,
} from "./words.ts"

/** A stretch of the earlier text and what the later one has instead. */
export interface Edit {
  a0: number
  a1: number
  b0: number
  b1: number
}

/** The same characters in both texts. */
export interface Block {
  a: number
  b: number
  length: number
}

/**
 * More differences than this in one place, and it counts as all new. The time
 * it takes grows with the square of it.
 */
const MAX_DIFFERENCES = 1000
const reach = new Int32Array((MAX_DIFFERENCES + 1) * (MAX_DIFFERENCES + 3))
const middleOf = (step: number) => step * (step + 2) + step + 1

/** How many differences to accept between this many tokens. */
type Limit = (a: number, b: number) => number
const noLimit: Limit = () => MAX_DIFFERENCES
/**
 * For words that people read: when most of them differ, or very many, what is
 * the same is so by chance. Tokens that were only added do not count.
 */
const readable: Limit = (a, b) =>
  Math.min(Math.max(a, b) + 10, Math.abs(a - b) + 150)

/** Longer text than this is compared line by line first. */
const MUCH_TEXT = 1000

/**
 * What turns `a` into `b`, in whole tokens, in order and never touching.
 * `blocks` are what is known to be the same, because the characters are. What
 * lies between them is compared as text, so that something that was deleted and
 * put back in the same place is no edit.
 */
export function align(a: string, b: string, blocks: readonly Block[]): Edit[] {
  if (a === b) return []
  const edits: Edit[] = []
  for (const gap of withoutDetours(a, b, wholeTokens(a, b, blocks))) {
    const old = a.slice(gap.a0, gap.a1)
    const wanted = b.slice(gap.b0, gap.b1)
    if (old === wanted) continue
    if (!old || !wanted) {
      edits.push(gap)
      continue
    }
    for (const edit of compareTexts(old, wanted)) {
      edits.push(moveBy(edit, gap))
    }
  }
  const joined = joinEdits(
    edits,
    (left, right) =>
      isReplacement(left) &&
      isReplacement(right) &&
      !a.slice(left.a1, right.a0).includes("\n") &&
      !hasWords(a.slice(left.a1, right.a0))
  )
  startAfterLines(a, b, joined)
  return joined
}

const isReplacement = ({ a0, a1, b0, b1 }: Edit) => a1 > a0 && b1 > b0

/**
 * Where the characters of `a` are in `b`. Unlike `align`, this also finds a
 * place inside a word, and does not care how the difference reads. `blocks` are
 * known to be the same. With `isSure`, the same text between those only counts
 * if there is nothing else or if it is long. A word can be there by chance.
 */
export function follow(
  a: string,
  b: string,
  blocks: readonly Block[] = [],
  isSure = false
): Edit[] {
  if (a === b) return []
  const found: Block[] = []
  for (const { a0, a1, b0, b1 } of gapsBetween(a, b, blocks)) {
    if (a0 === a1 || b0 === b1) continue
    const old = a.slice(a0, a1)
    const edits = comparePlaces(old, b.slice(b0, b1))
    for (const block of blocksOf(edits, old.length)) {
      const { length } = block
      const text = old.slice(block.a, block.a + length)
      const isAll = length === old.length && length === b1 - b0
      if (!isSure || isAll || countWords(text) >= FEW_WORDS) {
        found.push({ a: a0 + block.a, b: b0 + block.b, length })
      }
    }
  }
  const all = [...blocks, ...found].sort((x, y) => x.a - y.a)
  return gapsBetween(a, b, all)
}

function comparePlaces(a: string, b: string): Edit[] {
  return compareLines(a, b).map((edit) => {
    let { a0, a1, b0, b1 } = edit
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) {
      a0++
      b0++
    }
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) {
      a1--
      b1--
    }
    // Half a surrogate pair is no character.
    if (a0 > edit.a0 && isInsidePair(a, a0)) {
      a0--
      b0--
    }
    if (a1 < edit.a1 && isInsidePair(a, a1)) {
      a1++
      b1++
    }
    return { a0, a1, b0, b1 }
  })
}

/** What stays the same between the edits. */
export function blocksOf(edits: readonly Edit[], length: number): Block[] {
  const blocks: Block[] = []
  let a = 0
  let b = 0
  for (const edit of [...edits, { a0: length, a1: 0, b1: 0 }]) {
    if (edit.a0 > a) blocks.push({ a, b, length: edit.a0 - a })
    a = edit.a1
    b = edit.b1
  }
  return blocks
}

/** From the first text over the second to the third. */
export function chain(
  first: readonly Block[],
  second: readonly Block[]
): Block[] {
  const blocks: Block[] = []
  let i = 0
  let k = 0
  while (i < first.length && k < second.length) {
    const x = first[i]!
    const y = second[k]!
    const start = Math.max(x.b, y.a)
    const end = Math.min(x.b + x.length, y.a + y.length)
    if (start < end) {
      blocks.push({
        a: x.a + start - x.b,
        b: y.b + start - y.a,
        length: end - start,
      })
    }
    if (x.b + x.length < y.a + y.length) i++
    else k++
  }
  return blocks
}

const moveBy = (edit: Edit, { a0, b0 }: Edit): Edit => ({
  a0: a0 + edit.a0,
  a1: a0 + edit.a1,
  b0: b0 + edit.b0,
  b1: b0 + edit.b1,
})

function gapsBetween(a: string, b: string, blocks: readonly Block[]): Edit[] {
  const gaps: Edit[] = []
  let a0 = 0
  let b0 = 0
  for (const block of [...blocks, { a: a.length, b: b.length, length: 0 }]) {
    if (block.a > a0 || block.b > b0) {
      gaps.push({ a0, a1: block.a, b0, b1: block.b })
    }
    a0 = block.a + block.length
    b0 = block.b + block.length
  }
  return gaps
}

/** The gaps between the blocks, made longer until they cut no token. */
function wholeTokens(a: string, b: string, blocks: readonly Block[]): Edit[] {
  const gaps = gapsBetween(a, b, blocks)
  const whole: Edit[] = []
  for (const [i, gap] of gaps.entries()) {
    const start = whole.at(-1)?.a1 ?? 0
    while (
      gap.a0 > start &&
      (isInsideToken(a, gap.a0) || isInsideToken(b, gap.b0))
    ) {
      gap.a0--
      gap.b0--
    }
    const end = gaps[i + 1]?.a0 ?? a.length
    while (
      gap.a1 < end &&
      (isInsideToken(a, gap.a1) || isInsideToken(b, gap.b1))
    ) {
      gap.a1++
      gap.b1++
    }
    const last = whole.at(-1)
    if (last && last.a1 === gap.a0 && last.b1 === gap.b0) {
      last.a1 = gap.a1
      last.b1 = gap.b1
    } else whole.push(gap)
  }
  return whole
}

/** This many gaps are looked at together, to not take too long. */
const MAX_DETOUR = 8

/**
 * Leaves out gaps that together change nothing: if a line is deleted and typed
 * again after the empty line that followed it, the text can be as before.
 */
function withoutDetours(a: string, b: string, gaps: readonly Edit[]): Edit[] {
  const left: Edit[] = []
  for (let i = 0; i < gaps.length; i++) {
    const { a0, b0 } = gaps[i]!
    const end = gaps.slice(i, i + MAX_DETOUR).findLastIndex(({ a1, b1 }) => {
      const isBalanced = a1 - a0 === b1 - b0
      return isBalanced && a.slice(a0, a1) === b.slice(b0, b1)
    })
    if (end < 0) left.push(gaps[i]!)
    else i += end
  }
  return left
}

/**
 * A new line that was typed at the end of the line before it begins with the
 * line break. It reads better with its own, so this moves it on by one.
 */
function startAfterLines(a: string, b: string, edits: readonly Edit[]): void {
  for (const [i, edit] of edits.entries()) {
    const next = edits[i + 1]
    if (isReplacement(edit) || (next && next.a0 <= edit.a1 + 1)) continue
    const text = edit.b1 > edit.b0 ? b : a
    const start = edit.b1 > edit.b0 ? edit.b0 : edit.a0
    if (text[start] !== "\n" || a[edit.a1] !== "\n") continue
    edit.a0++
    edit.a1++
    edit.b0++
    edit.b1++
  }
}

function joinEdits(
  edits: readonly Edit[],
  isJoined: (left: Edit, right: Edit) => boolean
): Edit[] {
  const joined: Edit[] = []
  for (const edit of edits) {
    let current = { ...edit }
    for (;;) {
      const last = joined.at(-1)
      if (!last || !isJoined(last, current)) break
      joined.pop()
      current = { ...current, a0: last.a0, b0: last.b0 }
    }
    joined.push(current)
  }
  return joined
}

/** Compares two texts of which nothing is known. */
export function compareTexts(a: string, b: string): Edit[] {
  return hasSameWords(a, b)
    ? compareGaps(a, b)
    : withoutChance(a, compareLines(a, b, readable))
}

/** Long texts by line first. */
function compareLines(a: string, b: string, limit = noLimit): Edit[] {
  const isShort = Math.max(a.length, b.length) <= MUCH_TEXT
  if (isShort || !a.includes("\n") || !b.includes("\n")) {
    return compareTokens(a, b, tokensOf, limit)
  }
  const edits = compareTokens(a, b, linesOf, noLimit).flatMap((edit) =>
    compareTokens(
      a.slice(edit.a0, edit.a1),
      b.slice(edit.b0, edit.b1),
      tokensOf,
      limit
    ).map((inner) => moveBy(inner, edit))
  )
  return joinEdits(edits, touches)
}

/** For texts that only differ in gaps and line breaks. */
function compareGaps(a: string, b: string): Edit[] {
  const edits: Edit[] = []
  let [a0, b0] = [0, 0]
  for (;;) {
    let [a1, b1] = [a0, b0]
    while (/\s/.test(a[a1] ?? "")) a1++
    while (/\s/.test(b[b1] ?? "")) b1++
    if (a.slice(a0, a1) !== b.slice(b0, b1)) edits.push({ a0, a1, b0, b1 })
    if (a1 >= a.length) return edits
    while (a1 < a.length && !/\s/.test(a[a1]!) && a[a1] === b[b1]) {
      a1++
      b1++
    }
    a0 = a1
    b0 = b1
  }
}

const touches = (left: Edit, right: Edit) =>
  left.a1 === right.a0 && left.b1 === right.b0

const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/**
 * Two different sentences share some words by chance. Marking those as the same
 * makes a mess, so a few words between larger edits belong to them.
 */
function withoutChance(a: string, edits: readonly Edit[]): Edit[] {
  let current = [...edits]
  for (;;) {
    const joined = joinEdits(current, (left, right) => {
      const same = a.slice(left.a1, right.a0)
      if (!hasWords(same)) {
        return (
          isReplacement(left) && isReplacement(right) && !/\n\s*\n/.test(same)
        )
      }
      const size = same.trim().length
      return (
        countWords(same) < 4 &&
        size <= Math.max(left.a1 - left.a0, left.b1 - left.b0) &&
        size <= Math.max(right.a1 - right.a0, right.b1 - right.b0)
      )
    })
    if (joined.length === current.length) return joined
    current = joined
  }
}

/**
 * Compares all but the spaces, because those are the same nearly everywhere.
 * What is between two tokens that stay is looked at afterwards. The answer is
 * in characters.
 */
function compareTokens(
  a: string,
  b: string,
  divide: (text: string) => string[],
  limit: Limit
): Edit[] {
  const numbers = new Map<string, number>()
  const left = numberTokens(divide(a), numbers)
  const right = numberTokens(divide(b), numbers)
  const edits: Edit[] = []
  let a0 = 0
  let b0 = 0
  const addUntil = (a1: number, b1: number) => {
    if (a1 - a0 === b1 - b0 && a.slice(a0, a1) === b.slice(b0, b1)) return
    // Spaces that both have at the start or the end stay.
    const start = spacesAt(a, a0, a1, 1)
    if (start > 0 && start === spacesAt(b, b0, b1, 1)) {
      if (a.slice(a0, a0 + start) === b.slice(b0, b0 + start)) {
        a0 += start
        b0 += start
      }
    }
    const end = spacesAt(a, a1 - 1, a0 - 1, -1)
    if (end > 0 && end === spacesAt(b, b1 - 1, b0 - 1, -1)) {
      if (a.slice(a1 - end, a1) === b.slice(b1 - end, b1)) {
        a1 -= end
        b1 -= end
      }
    }
    edits.push({ a0, a1, b0, b1 })
  }
  let i = 0
  let k = 0
  const n = left.numbers.length
  const m = right.numbers.length
  const last: Edit = { a0: n, a1: n, b0: m, b1: m }
  for (const edit of [
    ...compareNumbers(left.numbers, right.numbers, limit),
    last,
  ]) {
    for (; i < edit.a0; i++, k++) {
      addUntil(left.starts[i]!, right.starts[k]!)
      a0 = left.ends[i]!
      b0 = right.ends[k]!
    }
    i = edit.a1
    k = edit.b1
  }
  addUntil(a.length, b.length)
  return edits
}

/** How many spaces there are from `from` on in one direction. */
function spacesAt(text: string, from: number, end: number, step: 1 | -1) {
  let at = from
  while (at !== end && isSpace(text, at)) at += step
  return Math.abs(at - from)
}

/** Numbers the tokens that are not only spaces. */
function numberTokens(tokens: readonly string[], known: Map<string, number>) {
  const numbers: number[] = []
  const starts: number[] = []
  const ends: number[] = []
  let at = 0
  for (const token of tokens) {
    const start = at
    at += token.length
    if (isSpace(token, 0) && isSpace(token, token.length - 1)) {
      if (!token.trim()) continue
    }
    let number = known.get(token)
    if (number === undefined) known.set(token, (number = known.size))
    numbers.push(number)
    starts.push(start)
    ends.push(at)
  }
  return { numbers: Int32Array.from(numbers), starts, ends }
}

/** How many could be the same, in whatever order. */
function countShared(
  a: Int32Array,
  b: Int32Array,
  start: number,
  endA: number,
  endB: number
): number {
  // The numbers count up from 0.
  const counts = new Int32Array(a.length + b.length)
  for (let i = start; i < endA; i++) counts[a[i]!]!++
  let shared = 0
  for (let i = start; i < endB; i++) if (counts[b[i]!]!-- > 0) shared++
  return shared
}

/** Myers' algorithm. */
function compareNumbers(a: Int32Array, b: Int32Array, limit: Limit): Edit[] {
  let start = 0
  const shorter = Math.min(a.length, b.length)
  while (start < shorter && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const all = { a0: start, a1: endA, b0: start, b1: endB }
  const n = endA - start
  const m = endB - start
  if (n === 0 && m === 0) return []
  if (n === 0 || m === 0) return [all]

  // How far one gets on each diagonal, step after step, to find the way back.
  // Step d has the diagonals from -d - 1 to d + 1, and begins at d * (d + 2).
  // Diagonal k is at `middleOf(d) + k`.
  const max = Math.min(n + m, limit(n, m), MAX_DIFFERENCES)
  // Often it is clear at once that too few of them are in both.
  if (n + m - 2 * countShared(a, b, start, endA, endB) > max) return [all]
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    const now = middleOf(d)
    const last = middleOf(d - 1)
    for (let k = -d; k <= d; k += 2) {
      let x = 0
      if (d > 0) {
        const down = k < d ? reach[last + k + 1]! : -1
        const across = k > -d ? reach[last + k - 1]! + 1 : -1
        x = Math.max(down, across)
      }
      let y = x - k
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++
        y++
      }
      reach[now + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return [all]

  const edits: Edit[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const last = middleOf(d - 1)
    const k = x - y
    const down = k < d ? reach[last + k + 1]! : -1
    const across = k > -d ? reach[last + k - 1]! + 1 : -1
    const isDown = down >= across
    const fromX = isDown ? down : across - 1
    const fromY = isDown ? fromX - (k + 1) : fromX - (k - 1)
    const edit = {
      a0: start + fromX,
      a1: start + (isDown ? fromX : fromX + 1),
      b0: start + fromY,
      b1: start + (isDown ? fromY + 1 : fromY),
    }
    const later = edits.at(-1)
    if (later && later.a0 === edit.a1 && later.b0 === edit.b1) {
      later.a0 = edit.a0
      later.b0 = edit.b0
    } else edits.push(edit)
    x = fromX
    y = fromY
  }
  return edits.reverse()
}
