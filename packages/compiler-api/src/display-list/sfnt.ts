import type { Bytes } from "@unitex/project-model"

import { textOfName } from "./glyph-names.ts"
import { firstGlyph } from "./format.ts"

/** A font as `FontFace` loads it, and what its glyphs mean. */
export interface PreparedFont {
  /** An OpenType file. Its characters are glyph numbers: see `firstGlyph`. */
  data: Bytes
  /** How many glyphs it has. */
  glyphs: number
  /** The text of glyphs whose character does not say it, by glyph number. */
  text: Record<string, string>
}

type Tables = Map<string, Uint8Array>

const collection = 0x74746366 // "ttcf"
const openType = 0x4f54544f // "OTTO"
const trueType = [0x00010000, 0x74727565]
/** The outlines and what draws them well. TeX has already shaped the text. */
const kept = ["CFF ", "cvt ", "fpgm", "glyf", "head", "hhea", "hmtx"].concat([
  "loca",
  "maxp",
  "OS/2",
  "prep",
])

const malformed = (what: string) => new TypeError(`Malformed font: ${what}`)
const viewOf = ({ buffer, byteOffset, byteLength }: Uint8Array) =>
  new DataView(buffer, byteOffset, byteLength)

/**
 * Prepares an OpenType or TrueType file. Null if it has no outlines that we can
 * draw as TeX does. `subfont` counts from 1, and 0 means the first.
 */
export function prepareSfnt(
  file: Uint8Array,
  subfont: number
): PreparedFont | null {
  const face = tablesOf(file, subfont)
  // A variable font also has a place in its design space, which lists lack.
  if (!face || face.tables.has("fvar")) return null
  const { signature, tables } = face
  const isDrawn =
    signature === openType
      ? tables.has("CFF ")
      : tables.has("glyf") && tables.has("loca")
  const maxp = tables.get("maxp")
  const needed = ["head", "hhea", "hmtx"].every((name) => tables.has(name))
  if (!isDrawn || !needed || !maxp || maxp.length < 6) return null
  const glyphs = viewOf(maxp).getUint16(4)
  if (glyphs < 2) return null

  const names =
    signature === openType
      ? cffNames(tables.get("CFF ")!)
      : postNames(tables.get("post"))
  const text: Record<string, string> = {}
  for (const [glyph, name] of names) {
    const meaning = glyph < glyphs ? textOfName(name) : ""
    if (meaning) text[glyph] = meaning
  }
  const drawn = [...tables].filter(([name]) => kept.includes(name))
  // Several tables can lie over the same bytes, but only a made-up font has that.
  const size = drawn.reduce((sum, [, { length }]) => sum + length, 0)
  if (size > file.length) throw malformed("overlapping tables")
  return { data: writeSfnt(signature, new Map(drawn), glyphs), glyphs, text }
}

function tablesOf(file: Uint8Array, subfont: number) {
  const view = viewOf(file)
  const part = (at: number, length: number) => {
    if (at + length > file.length) throw malformed("cut off")
    return file.subarray(at, at + length)
  }
  part(0, 12)
  let start = 0
  if (view.getUint32(0) === collection) {
    const face = Math.max(subfont, 1)
    if (face > view.getUint32(8)) throw malformed("no such font in the file")
    part(8 + 4 * face, 4)
    start = view.getUint32(8 + 4 * face)
    part(start, 12)
  }
  const signature = view.getUint32(start)
  if (signature !== openType && !trueType.includes(signature)) return null
  const count = view.getUint16(start + 4)
  part(start + 12, count * 16)
  const tables: Tables = new Map()
  for (let at = start + 12; at < start + 12 + count * 16; at += 16) {
    const name = latin1(file.subarray(at, at + 4))
    tables.set(name, part(view.getUint32(at + 8), view.getUint32(at + 12)))
  }
  return { signature, tables }
}

/** Puts tables into a file and adds those that every font must have. */
export function writeSfnt(
  signature: number,
  tables: Tables,
  glyphs: number
): Bytes {
  const all = new Map([
    ...tables,
    ["cmap", characterMap(glyphs)],
    ["name", nameTable()],
    // Version 3: no names, and no underline worth knowing.
    ["post", new Uint8Array(32).with(1, 3)],
    ["OS/2", tables.get("OS/2") ?? os2Table()],
  ] as [string, Uint8Array][])
  const sorted = [...all].sort(([a], [b]) => (a < b ? -1 : 1))

  const padded = (length: number) => Math.ceil(length / 4) * 4
  let at = 12 + 16 * sorted.length
  const size = sorted.reduce((sum, [, { length }]) => sum + padded(length), at)
  const file = new Uint8Array(size)
  const view = viewOf(file)
  const power = Math.floor(Math.log2(sorted.length))
  view.setUint32(0, signature)
  view.setUint16(4, sorted.length)
  view.setUint16(6, 16 * 2 ** power)
  view.setUint16(8, power)
  view.setUint16(10, 16 * (sorted.length - 2 ** power))
  let head = 0
  for (const [i, [name, table]] of sorted.entries()) {
    const entry = 12 + 16 * i
    file.set(table, at)
    if (name === "head") {
      if (table.length < 54) throw malformed("head")
      head = at
      view.setUint32(at + 8, 0)
    }
    for (let c = 0; c < 4; c++) file[entry + c] = name.charCodeAt(c)
    const end = at + padded(table.length)
    view.setUint32(entry + 4, checksum(file.subarray(at, end)))
    view.setUint32(entry + 8, at)
    view.setUint32(entry + 12, table.length)
    at = end
  }
  if (!head) throw malformed("no head")
  view.setUint32(head + 8, 0xb1b0afba - checksum(file))
  return file
}

function checksum(bytes: Uint8Array): number {
  const view = viewOf(bytes)
  let sum = 0
  for (let at = 0; at < bytes.length; at += 4) sum += view.getUint32(at)
  return sum >>> 0
}

/** One group: glyph 1 is the first character of our range, and so on. */
function characterMap(glyphs: number): Uint8Array {
  const table = new Uint8Array(40)
  const view = viewOf(table)
  view.setUint16(2, 1)
  view.setUint16(4, 3)
  view.setUint16(6, 10)
  view.setUint32(8, 12)
  view.setUint16(12, 12)
  view.setUint32(16, 28)
  view.setUint32(24, 1)
  view.setUint32(28, firstGlyph)
  view.setUint32(32, firstGlyph + glyphs - 2)
  view.setUint32(36, 1)
  return table
}

/** The family is "F", in the one encoding that every browser asks for. */
function nameTable(): Uint8Array {
  const ids = [1, 2, 4, 6]
  const table = new Uint8Array(6 + 12 * ids.length + 2)
  const view = viewOf(table)
  view.setUint16(2, ids.length)
  view.setUint16(4, 6 + 12 * ids.length)
  for (const [i, id] of ids.entries()) {
    const fields = [3, 1, 0x409, id, 2, 0]
    fields.forEach((field, j) => view.setUint16(6 + 12 * i + 2 * j, field))
  }
  view.setUint16(6 + 12 * ids.length, 0x46)
  return table
}

function os2Table(): Uint8Array {
  const table = new Uint8Array(78)
  const view = viewOf(table)
  view.setUint16(4, 400)
  view.setUint16(6, 5)
  view.setInt16(68, 800)
  view.setInt16(70, -200)
  view.setUint16(74, 1000)
  view.setUint16(76, 200)
  return table
}

export function latin1(bytes: Uint8Array): string {
  let text = ""
  for (let at = 0; at < bytes.length; at += 8192) {
    text += String.fromCharCode(...bytes.subarray(at, at + 8192))
  }
  return text
}

// Names of glyphs. They only matter for copying, so an odd table has none.

/** Such as `a.sc` or `f_j`. A plain name says no more than the character. */
const isTelling = (name: string) => /.[._]/.test(name)

function postNames(table: Uint8Array | undefined): Map<number, string> {
  const names = new Map<number, string>()
  if (!table || table.length < 34) return names
  const view = viewOf(table)
  if (view.getUint32(0) !== 0x00020000) return names
  const count = view.getUint16(32)
  if (table.length < 34 + 2 * count) return names
  const strings: string[] = []
  for (let at = 34 + 2 * count; at < table.length; at += 1 + table[at]!) {
    strings.push(latin1(table.subarray(at + 1, at + 1 + table[at]!)))
  }
  for (let glyph = 0; glyph < count; glyph++) {
    const name = strings[view.getUint16(34 + 2 * glyph) - 258]
    if (name && isTelling(name)) names.set(glyph, name)
  }
  return names
}

function cffNames(table: Uint8Array): Map<number, string> {
  try {
    return readCffNames(table)
  } catch (error) {
    if (error instanceof RangeError || error instanceof TypeError) {
      return new Map()
    }
    throw error
  }
}

/** How many names every CFF font knows without listing them. */
const standardNames = 391

function readCffNames(table: Uint8Array): Map<number, string> {
  const view = viewOf(table)
  const names = new Map<number, string>()
  const readIndex = (at: number) => {
    const count = view.getUint16(at)
    if (count === 0) return { items: [], end: at + 2 }
    const size = view.getUint8(at + 2)
    const offset = (i: number) => {
      let value = 0
      for (let b = 0; b < size; b++) {
        value = value * 256 + view.getUint8(at + 3 + i * size + b)
      }
      return value
    }
    const base = at + 2 + (count + 1) * size
    const items = Array.from({ length: count }, (_, i) =>
      table.subarray(base + offset(i), base + offset(i + 1))
    )
    return { items, end: base + offset(count) }
  }
  const fonts = readIndex(view.getUint8(2))
  const dicts = readIndex(fonts.end)
  const strings = readIndex(dicts.end).items
  const dict = readDict(dicts.items[0] ?? new Uint8Array())
  // A font for Chinese, Japanese or Korean has numbers instead of names.
  if (dict.has(0x0c1e)) return names
  let at = dict.get(15)?.[0] ?? 0
  const charStrings = dict.get(17)?.[0]
  if (at <= 2 || charStrings === undefined) return names
  const count = view.getUint16(charStrings)

  let glyph = 1
  const add = (id: number) => {
    const string = strings[id - standardNames]
    const name = string && string.length < 100 ? latin1(string) : ""
    if (isTelling(name)) names.set(glyph, name)
    glyph++
  }
  const format = view.getUint8(at++)
  while (glyph < count) {
    const first = view.getUint16(at)
    at += 2
    let left = 0
    if (format === 1) left = view.getUint8(at++)
    else if (format === 2) {
      left = view.getUint16(at)
      at += 2
    } else if (format !== 0) break
    for (let i = 0; i <= left && glyph < count; i++) add(first + i)
  }
  return names
}

function readDict(bytes: Uint8Array): Map<number, number[]> {
  const dict = new Map<number, number[]>()
  const view = viewOf(bytes)
  let numbers: number[] = []
  for (let at = 0; at < bytes.length;) {
    const byte = view.getUint8(at++)
    if (byte <= 21) {
      const key = byte === 12 ? 0x0c00 + view.getUint8(at++) : byte
      dict.set(key, numbers)
      numbers = []
    } else if (byte === 28) {
      numbers.push(view.getInt16(at))
      at += 2
    } else if (byte === 29) {
      numbers.push(view.getInt32(at))
      at += 4
    } else if (byte === 30) {
      // A real number, which none of what we read is.
      while ((view.getUint8(at++) & 0x0f) !== 0x0f);
      numbers.push(0)
    } else if (byte <= 246) numbers.push(byte - 139)
    else if (byte <= 250) {
      numbers.push((byte - 247) * 256 + view.getUint8(at++) + 108)
    } else numbers.push(-(byte - 251) * 256 - view.getUint8(at++) - 108)
  }
  return dict
}
