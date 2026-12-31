/**
 * Reads the notation of PDF: numbers, names, arrays, dictionaries and the words
 * between them. It knows no objects, streams or files, so what it reads is all
 * in the text that it gets.
 */
export type PdfValue =
  | number
  | boolean
  | null
  | PdfName
  | PdfString
  | PdfReference
  | PdfDictionary
  | PdfValue[]
export type PdfDictionary = ReadonlyMap<string, PdfValue>

export class PdfName {
  readonly name: string
  constructor(name: string) {
    this.name = name
  }
}
/** Its content is of no use to us. */
export class PdfString {}
/** To another object, which is not here. */
export class PdfReference {}
/** An operator. */
export class PdfWord {
  readonly word: string
  constructor(word: string) {
    this.word = word
  }
}

/** Something that this does not read. A viewer of PDFs may. */
export class Unsupported extends Error {
  override readonly name = "Unsupported"
}

const maxDepth = 16
/** TeX's longest length has 16,384 pt, so nothing is enlarged this much. */
export const maxNumber = 1_000_000

/** What a byte is: a part of a word if it is neither of these. */
const [regular, space, delimiter] = [0, 1, 2]
const kinds = new Uint8Array(256)
for (const code of [0, 9, 10, 12, 13, 32]) kinds[code] = space
for (const code of "()<>[]{}/%") kinds[code.charCodeAt(0)] = delimiter

const [plus, minus, dot, zero, nine] = [0x2b, 0x2d, 0x2e, 0x30, 0x39]
const [slash, open, close] = [0x2f, 0x5b, 0x5d]
const [less, greater, round, end, backslash] = [0x3c, 0x3e, 0x28, 0x29, 0x5c]
const percent = 0x25
const isLineEnd = (code: number) => code === 10 || code === 13

export class PdfTokens {
  private readonly bytes: Uint8Array
  private at = 0
  private depth = 0

  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }

  /** The next value or operator. Undefined at the end. */
  next(): PdfValue | PdfWord | undefined {
    const { bytes } = this
    this.space()
    if (this.at >= bytes.length) return undefined
    const code = bytes[this.at]!
    if (code <= nine && code >= plus && code !== slash) return this.number()
    switch (code) {
      case slash:
        this.at++
        return new PdfName(this.word())
      case open:
        this.at++
        return this.values(close)
      case less:
        if (bytes[this.at + 1] === less) {
          this.at += 2
          return dictionaryOf(this.values(greater))
        }
        return this.hexadecimal()
      case round:
        return this.string()
      default:
    }
    if (kinds[code] === delimiter) throw new Unsupported("delimiter")
    const word = this.word()
    if (word === "true" || word === "false") return word === "true"
    return word === "null" ? null : new PdfWord(word)
  }

  /** What says nothing: space, and comments up to the end of their line. */
  private space(): void {
    const { bytes } = this
    for (; this.at < bytes.length; this.at++) {
      const code = bytes[this.at]!
      if (code === percent) {
        while (this.at < bytes.length && !isLineEnd(bytes[this.at]!)) this.at++
      } else if (kinds[code] !== space) return
    }
  }

  private word(): string {
    const start = this.at
    const { bytes } = this
    while (this.at < bytes.length && kinds[bytes[this.at]!] === regular) {
      this.at++
    }
    // Not longer than what is a name or an operator in any document.
    if (this.at - start > 200) throw new Unsupported("long word")
    return String.fromCharCode(...bytes.subarray(start, this.at))
  }

  /** A sign, digits and a point. PDF has no exponents. */
  private number(): number {
    const { bytes } = this
    let code = bytes[this.at]!
    const isNegative = code === minus
    if (isNegative || code === plus) code = bytes[++this.at]!
    let [value, digits] = [0, 0]
    for (; code >= zero && code <= nine; code = bytes[++this.at]!, digits++) {
      value = value * 10 + code - zero
    }
    if (code === dot) {
      code = bytes[++this.at]!
      let [part, size] = [0, 1]
      for (; code >= zero && code <= nine; code = bytes[++this.at]!) {
        digits++
        // More do not fit into a number exactly, and nobody sees them.
        if (size >= 1e12) continue
        part = part * 10 + code - zero
        size *= 10
      }
      value += part / size
    }
    const isEnd = this.at >= bytes.length || kinds[code] !== regular
    if (digits === 0 || !isEnd) throw new Unsupported("number")
    if (value > maxNumber) throw new Unsupported("large number")
    return isNegative ? -value : value
  }

  /** What is in an array or a dictionary. */
  private values(last: typeof close | typeof greater): PdfValue[] {
    if (++this.depth > maxDepth) throw new Unsupported("depth")
    const { bytes } = this
    const values: PdfValue[] = []
    for (;;) {
      this.space()
      if (bytes[this.at] === last) {
        this.at++
        if (last === greater && bytes[this.at++] !== greater) {
          throw new Unsupported("end of a dictionary")
        }
        this.depth--
        return values
      }
      const value = this.next()
      if (value === undefined) throw new Unsupported("no end")
      if (!(value instanceof PdfWord)) values.push(value)
      else if (value.word === "R" && values.length >= 2) {
        values.splice(-2, 2, new PdfReference())
      } else throw new Unsupported("word in a value")
    }
  }

  private hexadecimal(): PdfString {
    const last = this.bytes.indexOf(greater, this.at)
    if (last < 0) throw new Unsupported("no end")
    this.at = last + 1
    return new PdfString()
  }

  private string(): PdfString {
    let depth = 0
    for (; this.at < this.bytes.length; this.at++) {
      const code = this.bytes[this.at]
      if (code === backslash) this.at++
      else if (code === round) depth++
      else if (code === end && --depth === 0) {
        this.at++
        return new PdfString()
      }
    }
    throw new Unsupported("no end")
  }
}

function dictionaryOf(values: readonly PdfValue[]): PdfDictionary {
  const map = new Map<string, PdfValue>()
  if (values.length % 2 > 0) throw new Unsupported("dictionary")
  for (let i = 0; i < values.length; i += 2) {
    const key = values[i]
    if (!(key instanceof PdfName)) throw new Unsupported("key")
    map.set(key.name, values[i + 1]!)
  }
  return map
}

/** The entries of a dictionary, with `<<` and `>>` around them or without. */
export function readDictionary(bytes: Uint8Array): PdfDictionary {
  const tokens = new PdfTokens(bytes)
  const values: PdfValue[] = []
  for (;;) {
    const value = tokens.next()
    if (value === undefined) break
    if (value instanceof PdfWord) throw new Unsupported("word in a value")
    values.push(value)
  }
  const [only] = values
  return values.length === 1 && only instanceof Map
    ? only
    : dictionaryOf(values)
}

/** So many numbers, or something that this does not read. */
export function numbersOf(value: PdfValue | undefined, count: number) {
  if (
    !Array.isArray(value) ||
    value.length !== count ||
    !value.every((item) => typeof item === "number")
  ) {
    throw new Unsupported("numbers")
  }
  return value as number[]
}
