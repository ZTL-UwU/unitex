/**
 * What a character is when text is divided into tokens: words, gaps, commands
 * and single signs. Diffs never cut through a token.
 */
const LINE = 1
const SPACE = 2
const WORD = 3
/** Chinese and Japanese have no spaces between words. */
const IDEOGRAPH = 4
const BACKSLASH = 5
const OTHER = 6
/** Belongs to the character before it: accents, and what joins emoji. */
const JOIN = 7
const JOINER = "\u200d"

const kinds = new Uint8Array(0x10000)

function kindOf(code: number): number {
  return (kinds[code] ||= findKind(String.fromCharCode(code)))
}

function findKind(character: string): number {
  if (character === "\n") return LINE
  if (character === "\\") return BACKSLASH
  if (/\s/.test(character)) return SPACE
  if (/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(character)) {
    return IDEOGRAPH
  }
  if (/[\p{M}\u200d]/u.test(character)) return JOIN
  return /[\p{L}\p{N}]/u.test(character) ? WORD : OTHER
}

/** A space or the like, but no line break. */
export const isSpace = (text: string, at: number) =>
  kindOf(text.charCodeAt(at)) === SPACE

/** Whether both halves of one character are around `at`. */
export const isInsidePair = (text: string, at: number) =>
  /[\ud800-\udbff]/.test(text[at - 1] ?? "") &&
  /[\udc00-\udfff]/.test(text[at] ?? "")

const isHalf = (code: number) => (code & 0xf800) === 0xd800

/** The kind of what is here, also of a letter that has two halves. */
function kindAt(text: string, at: number): number {
  const code = text.charCodeAt(at)
  if (!isHalf(code)) return kindOf(code)
  const start = isInsidePair(text, at) ? at - 1 : at
  const character = text.slice(start, start + 2)
  if (/^\p{sc=Han}/u.test(character)) return IDEOGRAPH
  if (/^[\p{M}\p{EMod}]/u.test(character)) return JOIN
  return /^[\p{L}\p{N}]/u.test(character) ? WORD : OTHER
}

/** The token that `at` is inside of, or that begins there. */
export function tokenAt(text: string, at: number): string {
  let start = at
  let end = at + 1
  while (isInsideToken(text, start)) start--
  while (isInsideToken(text, end)) end++
  return text.slice(start, end)
}

/** Whether a border here would cut a word or a character, not only a gap. */
export const isInsideWord = (text: string, at: number) =>
  isInsideToken(text, at) && !isSpace(text, at)

/** Whether the characters before and at `at` are in one token. */
export function isInsideToken(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false
  const left = text.charCodeAt(at - 1)
  const right = text.charCodeAt(at)
  // Nearly all characters have only one half, and this is asked for each.
  const hasHalves = isHalf(left) || isHalf(right)
  if (hasHalves && isInsidePair(text, at)) return true
  const kind = hasHalves ? kindAt(text, at) : kindOf(right)
  if (kind <= SPACE) return kind === SPACE && kindOf(left) === SPACE
  const before = hasHalves ? kindAt(text, at - 1) : kindOf(left)
  if (kind === JOIN) return before > SPACE
  if (before === JOIN && text[at - 1] === JOINER) return true
  if (kind !== WORD) return false
  return before === WORD || before === BACKSLASH || before === JOIN
}

export function tokensOf(text: string): string[] {
  const tokens: string[] = []
  let start = 0
  for (let at = 1; at <= text.length; at++) {
    if (isInsideToken(text, at)) continue
    tokens.push(text.slice(start, at))
    start = at
  }
  return tokens
}

/** Shorter text can be in two places by chance. */
export const FEW_WORDS = 6

/** Letters, digits or ideographs, and not only signs and gaps. */
export function hasWords(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const kind = kindOf(text.charCodeAt(i))
    if (kind === WORD || kind === IDEOGRAPH) return true
  }
  return false
}

/** Leaves out single letters. Two ideographs count as a word. */
export function countWords(text: string): number {
  let words = 0
  let ideographs = 0
  let length = 0
  for (let i = 0; i <= text.length; i++) {
    const kind = i < text.length ? kindOf(text.charCodeAt(i)) : LINE
    if (kind === JOIN) continue
    if (kind === WORD) length++
    else {
      if (length > 1) words++
      length = 0
      if (kind === IDEOGRAPH) ideographs++
    }
  }
  return words + Math.ceil(ideographs / 2)
}

/** The words and signs, without what is between them. */
export const wordsOf = (text: string) =>
  tokensOf(text).filter((token) => token.trim() !== "")

/** How many characters are not gaps. */
export function sizeOf(text: string, start = 0, end = text.length): number {
  let size = 0
  for (let i = start; i < end; i++) {
    if (kindOf(text.charCodeAt(i)) > SPACE) size++
  }
  return size
}

export const onOneLine = (text: string) => text.replace(/\s+/g, " ").trim()
/** Whether two texts differ in nothing but gaps and line breaks. */
export function hasSameWords(a: string, b: string): boolean {
  // Mostly the first characters tell.
  let i = 0
  let k = 0
  for (;;) {
    while (i < a.length && kindOf(a.charCodeAt(i)) <= SPACE) i++
    while (k < b.length && kindOf(b.charCodeAt(k)) <= SPACE) k++
    if (i >= a.length || k >= b.length) break
    if (a[i++] !== b[k++]) return false
  }
  if (i < a.length || k < b.length) return false
  const words = wordsOf(b)
  return wordsOf(a).every((word, i) => word === words[i])
}

/** A slice keeps the text it was cut from in memory. This does not. */
export const ownCopy = (text: string) => ` ${text}`.slice(1)
