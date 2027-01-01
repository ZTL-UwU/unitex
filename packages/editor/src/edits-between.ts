/** Offsets in the text before all edits. They are in order and apart. */
export interface OffsetEdit {
  from: number
  to: number
  text: string
}

/** This many equal characters, without white space, are taken for the same. */
const same = 6
/** How far to look for them: characters that go and that come, together. */
const farthest = 250

const isSpace = (char: string | undefined) =>
  char === " " || char === "\n" || char === "\t"
const isSecondHalf = (char: string | undefined) =>
  char !== undefined && /[\udc00-\udfff]/.test(char)

function behindSpace(text: string, at: number): number {
  while (isSpace(text[at])) at++
  return at
}

/**
 * Small edits that turn a text into the formatted one, so that carets stay
 * where they are, and what others type stays in its place. They are right for
 * any two texts, and small if little but white space differs. It takes one walk
 * through both, as a book has to be done at once.
 */
export function editsBetween(before: string, after: string): OffsetEdit[] {
  const edits: OffsetEdit[] = []
  let i = 0
  let j = 0
  const replaceTo = (to: number, end: number) => {
    const text = after.slice(j, end)
    const last = edits.at(-1)
    if (last?.to === i) {
      last.to = to
      last.text += text
    } else edits.push({ from: i, to, text })
    i = to
    j = end
  }
  while (i < before.length || j < after.length) {
    if (before[i] === after[j]) {
      i++
      j++
      continue
    }
    let to = behindSpace(before, i)
    let end = behindSpace(after, j)
    if ((to > i || end > j) && before[to] === after[end]) {
      while (to > i && end > j && before[to - 1] === after[end - 1]) {
        to--
        end--
      }
      replaceTo(to, end)
    } else {
      if (isSecondHalf(before[i]) || isSecondHalf(after[j])) {
        // Only if the first halves were the same.
        const last = edits.at(-1)
        if (i > 0 && j > 0 && last?.to !== i) {
          i--
          j--
        }
      }
      replaceTo(...nextSame(before, i, after, j))
    }
  }
  return edits
}

/** Where something at this offset is after the edits. */
export function offsetAfter(edits: readonly OffsetEdit[], at: number): number {
  let moved = at
  for (const { from, to, text } of edits) {
    // A caret before a word goes along when the word is indented.
    if (to <= at) moved += text.length - (to - from)
    else if (from < at) return moved + Math.min(0, text.length - (at - from))
    else break
  }
  return moved
}

/** Where both go on in the same way, such as behind a comma that was added. */
function nextSame(
  before: string,
  i: number,
  after: string,
  j: number
): [number, number] {
  const left = before.length - i
  const right = after.length - j
  for (let sum = 1; sum <= Math.min(farthest, left + right); sum++) {
    for (let a = Math.max(0, sum - right); a <= Math.min(sum, left); a++) {
      const b = sum - a
      if (goesOnAs(before, i + a, after, j + b)) return [i + a, j + b]
    }
  }
  return [before.length, after.length]
}

function goesOnAs(before: string, i: number, after: string, j: number) {
  if (isSecondHalf(before[i]) || isSecondHalf(after[j])) return false
  for (let k = 0; k < same; k++, i++, j++) {
    i = behindSpace(before, i)
    j = behindSpace(after, j)
    if (before[i] !== after[j]) return false
    if (i >= before.length) return true
  }
  return true
}
