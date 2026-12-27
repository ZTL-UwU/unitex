import { textOfName } from "./glyph-names.ts"
import { fontOf, type Outline } from "./outlines.ts"
import { latin1, type PreparedFont } from "./sfnt.ts"

/*
 * Reading Type 1 fonts and running their glyphs is adapted from src/type1.ts of
 * the VS Code extension of realtime-tex:
 *
 * MIT License, Copyright (c) 2026 Henry Yang. The text of the licence is in
 * LICENSE-realtime-tex.txt, beside this file.
 */

interface Type1Font {
  /** Font units per em. */
  unitsPerEm: number
  /** Names of glyphs by character. */
  encoding: (string | undefined)[]
  subroutines: Map<number, Uint8Array>
  glyphs: Map<string, Uint8Array>
}

/**
 * Turns a Type 1 font into an OpenType font whose glyph `c + 1` is character `c`
 * of the encoding. `encoding` replaces the font's own. The browser does not know
 * Type 1 fonts, and TeX knows them only by character.
 */
export function prepareType1(
  file: Uint8Array,
  encoding: string[] | undefined,
  { slant, extend }: { slant: number; extend: number }
): PreparedFont | null {
  const font = readType1(file)
  const names = encoding ?? font.encoding
  const scale = 1000 / font.unitsPerEm
  const text: Record<string, string> = {}
  const budget = { steps: maxSteps }
  /** Several characters can have the same glyph. */
  const known = new Map<string, Outline>()
  let drawn = 0
  const outlines: Outline[] = []
  for (let character = 0; character < 256; character++) {
    const name = names[character]
    const outline: Outline = (name && known.get(name)) || []
    outlines.push(outline)
    if (!name || name === ".notdef" || !font.glyphs.has(name)) continue
    const meaning = textOfName(name)
    if (meaning) text[character + 1] = meaning
    if (!known.has(name)) {
      known.set(name, outline)
      new Runner(font, budget, (points) => {
        const placed = points.map((value, i) =>
          i % 2 === 0
            ? scale * (extend * value + slant * points[i + 1]!)
            : scale * value
        )
        outline.push(placed)
        if (++drawn > maxDrawn) budget.steps = 0
      }).run(name)
    } else drawn += outline.length
    if (budget.steps < 0 || drawn > maxDrawn) return null
  }
  return fontOf(outlines, text)
}

function decrypt(data: Uint8Array, key: number, skip: number): Uint8Array {
  const plain = new Uint8Array(data.length)
  let state = key
  for (const [i, byte] of data.entries()) {
    plain[i] = byte ^ (state >> 8)
    state = ((byte + state) * 52845 + 22719) & 0xffff
  }
  return plain.subarray(skip)
}

/** Its readable part, and the part after `eexec`, which is still encrypted. */
function split(file: Uint8Array): { clear: string; encrypted: Uint8Array } {
  if (file[0] !== 0x80) {
    const text = latin1(file)
    const at = text.indexOf("eexec")
    if (at < 0) return { clear: text, encrypted: new Uint8Array() }
    const digits = text.slice(at + 5).replace(/[^0-9a-fA-F]/g, "")
    const encrypted = Uint8Array.from({ length: digits.length >> 1 }, (_, i) =>
      parseInt(digits.slice(2 * i, 2 * i + 2), 16)
    )
    return { clear: text.slice(0, at + 5), encrypted }
  }
  // Segments: 0x80, 1 for text or 2 for bytes, and the length.
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const text: Uint8Array[] = []
  const secret: number[] = []
  for (let at = 0; at + 6 <= file.length && file[at] === 0x80;) {
    const type = file[at + 1]
    if (type !== 1 && type !== 2) break
    const end = at + 6 + view.getUint32(at + 2, true)
    const segment = file.subarray(at + 6, end)
    if (type === 2) for (const byte of segment) secret.push(byte)
    else if (secret.length === 0) text.push(segment)
    at = end
  }
  const encrypted = Uint8Array.from(secret)
  return { clear: text.map(latin1).join(""), encrypted }
}

function readType1(file: Uint8Array): Type1Font {
  const { clear, encrypted } = split(file)
  const matrix = /\/FontMatrix\s*\[\s*([\d.eE+-]+)/.exec(clear)
  const unit = Number(matrix?.[1] ?? 0.001)
  const encoding: (string | undefined)[] = []
  if (/\/Encoding\s+StandardEncoding/.test(clear)) {
    encoding.push(...standardEncoding)
  } else {
    const entry = /dup\s+(\d{1,3})\s*\/([^\s/]+)\s+put/g
    for (const [, character, name] of clear.matchAll(entry)) {
      encoding[Number(character)] = name
    }
  }

  const bytes = decrypt(encrypted, 55665, 4)
  const text = latin1(bytes)
  const hidden = Number(/\/lenIV\s+(-?\d+)/.exec(text)?.[1] ?? 4)
  /** Everything of the form `name length RD bytes`, from one place to another. */
  const read = (pattern: RegExp, from: number, to: number) => {
    const found: [string, Uint8Array][] = []
    pattern.lastIndex = from
    for (;;) {
      const match = from < 0 ? null : pattern.exec(text)
      if (!match || match.index >= to) return found
      const start = match.index + match[0].length
      const end = start + Number(match[2])
      const code = bytes.subarray(start, end)
      found.push([match[1]!, hidden < 0 ? code : decrypt(code, 4330, hidden)])
      pattern.lastIndex = end
    }
  }
  const charStrings = text.indexOf("/CharStrings")
  // Their number looks like the length of a glyph.
  const glyphs = charStrings < 0 ? -1 : charStrings + "/CharStrings".length
  const subroutines = read(
    /dup\s+(\d+)\s+(\d+)\s+\S+ /g,
    text.indexOf("/Subrs"),
    charStrings
  )
  return {
    unitsPerEm: unit > 0 && Number.isFinite(1 / unit) ? 1 / unit : 1000,
    encoding,
    subroutines: new Map(
      subroutines.map(([number, code]) => [Number(number), code])
    ),
    glyphs: new Map(
      read(/\/([^\s/[\]{}()<>%]+)\s+(\d+)\s+\S+ /g, glyphs, text.length)
    ),
  }
}

/**
 * For all glyphs of a font, and many times what a real one needs. A broken font
 * must not run forever.
 */
const maxSteps = 1_000_000
/** Moves, lines and curves, also counted again for each use of a glyph. */
const maxDrawn = 200_000
const maxNesting = 12

/**
 * Runs the program of a glyph. `draw` gets the points of a move, a line or a
 * curve: 2, 4 or 6 numbers that differ by their length, a line having its end
 * twice.
 */
class Runner {
  private readonly font: Type1Font
  /** Below 0 if the font took too many. */
  private readonly budget: { steps: number }
  private readonly draw: (points: number[]) => void
  private stack: number[] = []
  private x = 0
  private y = 0
  /** The left side bearing, which places an accent. */
  private bearing = 0
  private isFlex = false
  private isDone = false

  constructor(
    font: Type1Font,
    budget: { steps: number },
    draw: (points: number[]) => void
  ) {
    this.font = font
    this.budget = budget
    this.draw = draw
  }

  run(name: string): void {
    const code = this.font.glyphs.get(name)
    if (code) this.execute(code, 0)
  }

  private move(dx: number, dy: number): void {
    this.x += dx
    this.y += dy
    this.draw([this.x, this.y])
  }

  private line(dx: number, dy: number): void {
    this.x += dx
    this.y += dy
    this.draw([this.x, this.y, this.x, this.y])
  }

  private curve(deltas: number[]): void {
    const points: number[] = []
    for (let i = 0; i < 6; i += 2) {
      this.x += deltas[i]!
      this.y += deltas[i + 1]!
      points.push(this.x, this.y)
    }
    this.draw(points)
  }

  /** Takes the last numbers from the stack, with 0 for those that lack. */
  private take(count: number): number[] {
    const taken = this.stack.splice(-count)
    while (taken.length < count) taken.unshift(0)
    return taken
  }

  private execute(code: Uint8Array, nesting: number): void {
    if (nesting > maxNesting) return
    for (let i = 0; i < code.length && !this.isDone;) {
      if (--this.budget.steps < 0) return
      const byte = code[i++]!
      const next = () => code[i++] ?? 0
      if (byte >= 32) {
        if (byte <= 246) this.stack.push(byte - 139)
        else if (byte <= 250) {
          this.stack.push((byte - 247) * 256 + next() + 108)
        } else if (byte <= 254) {
          this.stack.push(-(byte - 251) * 256 - next() - 108)
        } else {
          const [a, b, c, d] = [next(), next(), next(), next()]
          this.stack.push((a << 24) | (b << 16) | (c << 8) | d)
        }
        continue
      }
      if (byte === 10) {
        const subroutine = this.font.subroutines.get(this.stack.pop() ?? -1)
        if (subroutine) this.execute(subroutine, nesting + 1)
      } else if (byte === 11) return
      else if (byte === 12) this.executeEscape(next(), nesting)
      else {
        // The points of a flex stay on the stack until its end.
        const isKept = this.isFlex && [4, 21, 22].includes(byte)
        if (isKept) this.addFlexPoint(byte)
        else {
          this.executeSimple(byte)
          this.stack.length = 0
        }
      }
    }
  }

  private addFlexPoint(byte: number): void {
    if (byte === 4) this.stack.splice(-1, 0, 0)
    else if (byte === 22) this.stack.push(0)
  }

  private executeSimple(byte: number): void {
    switch (byte) {
      case 4:
        return this.move(0, this.take(1)[0]!)
      case 5: {
        const [dx, dy] = this.take(2) as [number, number]
        return this.line(dx, dy)
      }
      case 6:
        return this.line(this.take(1)[0]!, 0)
      case 7:
        return this.line(0, this.take(1)[0]!)
      case 8:
        return this.curve(this.take(6))
      case 13: {
        const [bearing] = this.take(2) as [number, number]
        this.x += bearing
        this.bearing = bearing
        return
      }
      case 14:
        this.isDone = true
        return
      case 21: {
        const [dx, dy] = this.take(2) as [number, number]
        return this.move(dx, dy)
      }
      case 22:
        return this.move(this.take(1)[0]!, 0)
      case 30: {
        const [dy1, dx2, dy2, dx3] = this.take(4)
        return this.curve([0, dy1!, dx2!, dy2!, dx3!, 0])
      }
      case 31: {
        const [dx1, dx2, dy2, dy3] = this.take(4)
        return this.curve([dx1!, 0, dx2!, dy2!, 0, dy3!])
      }
      // Closing a path and hints. A path is closed by the next move anyway.
      default:
    }
  }

  private executeEscape(byte: number, nesting: number): void {
    const { stack } = this
    if (byte === 12) {
      const [a, b] = this.take(2) as [number, number]
      stack.push(b === 0 ? 0 : a / b)
    } else if (byte === 16) {
      const [count, number] = this.take(2) as [number, number]
      if (number === 1 && count === 0) this.isFlex = true
      else if (number === 0 && count === 3 && this.isFlex) this.endFlex()
      // The arguments of others stay for the `pop` that follows.
    } else if (byte === 17) {
      // `pop`: what it takes is on our stack already.
    } else {
      if (byte === 6) this.executeAccented(nesting)
      else if (byte === 7) {
        const [bearing, y] = this.take(4) as [number, number]
        this.x += bearing
        this.y += y
        this.bearing = bearing
      }
      stack.length = 0
    }
  }

  /** Two curves that a printer may draw as a line. We never do. */
  private endFlex(): void {
    this.isFlex = false
    const [, endX, endY] = this.take(3) as [number, number, number]
    const points = this.take(14)
    // The first point is a reference for the second one.
    points[2]! += points[0]!
    points[3]! += points[1]!
    this.curve(points.slice(2, 8))
    this.curve(points.slice(8, 14))
    this.stack.push(endX, endY)
  }

  /** An accented letter, made of two other glyphs of the standard encoding. */
  private executeAccented(nesting: number): void {
    const [bearing, dx, dy, base, accent] = this.take(5) as [
      number,
      number,
      number,
      number,
      number,
    ]
    const left = this.x - this.bearing
    const place = left + this.bearing - bearing + dx
    for (const [character, x, y] of [
      [base, left, 0],
      [accent, place, dy],
    ] as const) {
      this.x = x
      this.y = y
      this.stack.length = 0
      this.isDone = false
      const code = this.font.glyphs.get(standardEncoding[character] ?? "")
      if (code) this.execute(code, nesting + 1)
    }
    this.isDone = true
  }
}

/** Adobe's StandardEncoding. */
const standardEncoding: (string | undefined)[] = []
const encode = (first: number, names: string) => {
  for (const [i, name] of names.trim().split(/\s+/).entries()) {
    if (name !== "-") standardEncoding[first + i] = name
  }
}
encode(
  32,
  `space exclam quotedbl numbersign dollar percent ampersand quoteright
  parenleft parenright asterisk plus comma hyphen period slash zero one two
  three four five six seven eight nine colon semicolon less equal greater
  question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft
  backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k
  l m n o p q r s t u v w x y z braceleft bar braceright asciitilde`
)
encode(
  161,
  `exclamdown cent sterling fraction yen florin section currency quotesingle
  quotedblleft guillemotleft guilsinglleft guilsinglright fi fl - endash dagger
  daggerdbl periodcentered - paragraph bullet quotesinglbase quotedblbase
  quotedblright guillemotright ellipsis perthousand - questiondown - grave acute
  circumflex tilde macron breve dotaccent dieresis - ring cedilla -
  hungarumlaut ogonek caron emdash`
)
encode(
  225,
  `AE - ordfeminine - - - - Lslash Oslash OE ordmasculine - - - - - ae - - -
  dotlessi - - lslash oslash oe germandbls`
)
