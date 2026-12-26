import { Unzlib } from "fflate"

/** Boxes and points in big points from the top-left corner of the page. */
export interface PageLinks {
  links: {
    box: { x: number; y: number; width: number; height: number }
    to: { url: string } | { destination: string }
  }[]
  destinations: { name: string; x: number; y: number }[]
}
/** By page, counting from 0. Without pages that have none. */
export type PdfLinks = Map<number, PageLinks>

/** Documents can write any PDF they like, so everything has an end. */
const limits = {
  pages: 50_000,
  links: 100_000,
  depth: 40,
  /** Of an address or a name, which is a link without a use beyond this. */
  text: 8192,
  /** Of all of them. Each link has its own when they go to the page. */
  texts: 16 * 2 ** 20,
}

/** What reading a file can take. A book with 6,000 links needs a tenth of it. */
class Budget {
  readonly #left = {
    /** Unpacked. */
    bytes: 64 * 2 ** 20,
    /** Looked at, also if that is the same place again. */
    scanned: 64 * 2 ** 20,
    /** Whatever the file can repeat. */
    values: 3_000_000,
  }

  spend(kind: "bytes" | "scanned" | "values", amount = 1) {
    if ((this.#left[kind] -= amount) < 0) throw new Unreadable()
  }
}
/** Its own objects take the memory of some more values. */
const dictionaryCost = 5

/** Names are strings with a slash, and strings are in an object. */
type Value =
  | null
  | boolean
  | number
  | string
  | { text: string }
  | { ref: number }
  | Value[]
  | Dictionary
type Dictionary = Map<string, Value>

const isRef = (value: Value): value is { ref: number } =>
  typeof value === "object" && value !== null && "ref" in value
const isText = (value: Value): value is { text: string } =>
  typeof value === "object" && value !== null && "text" in value

/**
 * The links in a PDF, because the lists of rtex do not have them. Null if this
 * cannot read the file. It knows what LuaTeX writes, and not all of PDF.
 */
export function readPdfLinks(data: Uint8Array): PdfLinks | null {
  try {
    return new Document(data).links()
  } catch (error) {
    // An object that leads to itself fills the stack.
    if (error instanceof Unreadable || error instanceof RangeError) return null
    throw error
  }
}

class Unreadable extends Error {}

const Char = {
  LineFeed: 10,
  Return: 13,
  Percent: 37,
  Open: 40,
  Close: 41,
  Slash: 47,
  Less: 60,
  More: 62,
  OpenList: 91,
  Backslash: 92,
  CloseList: 93,
} as const

const isSpace = (byte: number) => byte <= 32
const isDelimiter = (byte: number) =>
  "()<>[]{}/%".includes(String.fromCharCode(byte))

class Reader {
  readonly data: Uint8Array
  readonly #budget: Budget
  at: number
  constructor(data: Uint8Array, budget: Budget, at = 0) {
    this.data = data
    this.#budget = budget
    this.at = at
  }

  #skip() {
    const start = this.at
    this.#findNext()
    this.#budget.spend("scanned", this.at - start)
  }
  #findNext() {
    const { data } = this
    for (; this.at < data.length; this.at++) {
      const byte = data[this.at]!
      if (byte === Char.Percent) {
        while (this.at < data.length && data[this.at] !== Char.LineFeed)
          this.at++
      } else if (!isSpace(byte)) return
    }
  }

  /** The next word, such as `obj` or `12`. */
  word(): string {
    this.#skip()
    const start = this.at
    while (this.at < this.data.length) {
      const byte = this.data[this.at]!
      if (isSpace(byte) || isDelimiter(byte)) break
      this.at++
      if (this.at - start > 200) throw new Unreadable()
    }
    return String.fromCharCode(...this.data.subarray(start, this.at))
  }

  value(depth = 0): Value {
    if (depth > limits.depth) throw new Unreadable()
    this.#budget.spend("values")
    this.#skip()
    const { data } = this
    switch (data[this.at]) {
      case undefined:
        throw new Unreadable()
      case Char.Slash:
        this.at++
        return `/${this.word().replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))}`
      case Char.Open:
        return { text: this.#string() }
      case Char.OpenList: {
        this.at++
        const list: Value[] = []
        for (;;) {
          this.#skip()
          if (data[this.at] === Char.CloseList) break
          list.push(this.value(depth + 1))
        }
        this.at++
        return list
      }
      case Char.Less: {
        if (data[this.at + 1] !== Char.Less) return { text: this.#hex() }
        this.at += 2
        this.#budget.spend("values", dictionaryCost)
        const entries: Dictionary = new Map()
        for (;;) {
          this.#skip()
          if (data[this.at] === Char.More) break
          const key = this.value(depth + 1)
          if (typeof key !== "string") throw new Unreadable()
          entries.set(key.slice(1), this.value(depth + 1))
        }
        this.at += 2
        return entries
      }
      default:
        return this.#atom()
    }
  }

  #atom(): Value {
    const word = this.word()
    if (word === "true") return true
    if (word === "false") return false
    if (word === "null") return null
    const number = Number(word)
    if (word === "" || Number.isNaN(number)) throw new Unreadable()
    if (!Number.isInteger(number) || number < 0) return number
    // `12 0 R` refers to an object.
    const { at } = this
    if (/^\d+$/.test(this.word()) && this.word() === "R") return { ref: number }
    this.at = at
    return number
  }

  /** Of a long one only the start, which is enough to see that it is long. */
  #string(): string {
    const { data } = this
    const bytes: number[] = []
    const start = this.at
    const add = (byte: number) => {
      if (bytes.length < 2 * limits.text + 8) bytes.push(byte)
    }
    let depth = 0
    for (; this.at < data.length; this.at++) {
      const byte = data[this.at]!
      if (byte === Char.Backslash) {
        const next = data[++this.at]!
        const digits = /^[0-7]{1,3}/.exec(
          String.fromCharCode(...data.subarray(this.at, this.at + 3))
        )?.[0]
        if (digits) {
          add(parseInt(digits, 8) & 255)
          this.at += digits.length - 1
        } else if (next !== Char.LineFeed && next !== Char.Return) {
          const special = "nrtbf".indexOf(String.fromCharCode(next))
          add(special < 0 ? next : [10, 13, 9, 8, 12][special]!)
        }
        continue
      }
      if (byte === Char.Open && depth++ === 0) continue
      if (byte === Char.Close && --depth === 0) break
      add(byte)
    }
    this.at++
    this.#budget.spend("scanned", this.at - start)
    return textOf(bytes)
  }

  #hex(): string {
    const end = this.data.indexOf(Char.More, this.at)
    if (end < 0) throw new Unreadable()
    this.#budget.spend("scanned", end - this.at)
    const digits = String.fromCharCode(
      ...this.data.subarray(this.at + 1, Math.min(end, this.at + 60_000))
    ).replace(/\s/g, "")
    this.at = end + 1
    return textOf(
      Array.from(digits.matchAll(/..?/g), ([pair]) =>
        parseInt(pair.padEnd(2, "0"), 16)
      )
    )
  }
}

function textOf(bytes: number[]): string {
  const isWide = bytes[0] === 0xfe && bytes[1] === 0xff
  return isWide
    ? new TextDecoder("utf-16be").decode(Uint8Array.from(bytes.slice(2)))
    : bytes.map((byte) => String.fromCharCode(byte)).join("")
}

class Document {
  readonly #data: Uint8Array
  readonly #budget = new Budget()
  /** Where an object is: in the file, or its number in a packed object. */
  readonly #places = new Map<
    number,
    { at: number } | { pack: number; index: number }
  >()
  /** Unpacked objects, with where in them each one starts. */
  readonly #packs = new Map<
    number,
    { data: Uint8Array; starts: Map<number, number> }
  >()
  readonly #known = new Map<number, Value>()
  #root: Value = null

  constructor(data: Uint8Array) {
    this.#data = data
    const end = String.fromCharCode(...data.subarray(-1024))
    const at = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(end)?.[1]
    if (at === undefined) throw new Unreadable()
    this.#readTable(Number(at))
  }

  #reader(at: number, data = this.#data) {
    return new Reader(data, this.#budget, at)
  }

  #readTable(at: number) {
    const reader = this.#reader(at)
    if (reader.word() !== "xref") {
      const { entries, data } = this.#stream(at)
      this.#root = entries.get("Root") ?? null
      this.#readPackedTable(entries, data)
      return
    }
    for (;;) {
      const word = reader.word()
      if (word === "trailer") break
      const [first, count] = [natural(word), natural(reader.word())]
      for (let i = 0; i < count; i++) {
        const place = natural(reader.word())
        reader.word()
        this.#budget.spend("values")
        if (reader.word() === "n") this.#places.set(first + i, { at: place })
      }
    }
    const trailer = reader.value()
    if (trailer instanceof Map) this.#root = trailer.get("Root") ?? null
  }

  #readPackedTable(entries: Dictionary, data: Uint8Array) {
    const widths = numbers(entries.get("W") ?? null, 3)
    const [size] = numbers([entries.get("Size") ?? null], 1)
    const index = entries.get("Index")
    const parts = Array.isArray(index)
      ? numbers(index, index.length)
      : [0, size!]
    const total = widths.reduce((a, b) => a + b, 0)
    if (total === 0 || total > 24) throw new Unreadable()
    let at = 0
    const next = (width: number) => {
      let value = 0
      for (let i = 0; i < width; i++) value = value * 256 + (data[at++] ?? 0)
      return value
    }
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [first, count] = [parts[i]!, parts[i + 1]!]
      for (let k = 0; k < count && at + total <= data.length; k++) {
        this.#budget.spend("values")
        const kind = widths[0] === 0 ? 1 : next(widths[0]!)
        const [a, b] = [next(widths[1]!), next(widths[2]!)]
        if (kind === 1) this.#places.set(first + k, { at: a })
        if (kind === 2) this.#places.set(first + k, { pack: a, index: b })
      }
    }
  }

  /** The object that starts there. */
  #object(at: number): { value: Value; end: number } {
    const reader = this.#reader(at)
    const [, , word] = [reader.word(), reader.word(), reader.word()]
    if (word !== "obj") throw new Unreadable()
    const value = reader.value()
    return { value, end: reader.at }
  }

  #stream(at: number): { entries: Dictionary; data: Uint8Array } {
    const { value: entries, end } = this.#object(at)
    if (!(entries instanceof Map)) throw new Unreadable()
    const reader = this.#reader(end)
    if (reader.word() !== "stream") throw new Unreadable()
    let start = reader.at
    if (this.#data[start] === Char.Return) start++
    if (this.#data[start] === Char.LineFeed) start++
    const length = this.#get(entries.get("Length") ?? null)
    if (typeof length !== "number") throw new Unreadable()
    const data = this.#data.subarray(start, start + length)
    const filter = entries.get("Filter") ?? null
    if (filter === null) return { entries, data }
    if (filter !== "/FlateDecode" || entries.has("DecodeParms")) {
      throw new Unreadable()
    }
    return { entries, data: unpack(data, this.#budget) }
  }

  #pack(number: number) {
    const known = this.#packs.get(number)
    if (known) return known
    const place = this.#places.get(number)
    if (!place || !("at" in place)) throw new Unreadable()
    const { entries, data } = this.#stream(place.at)
    const [count, first] = numbers(
      [entries.get("N") ?? null, entries.get("First") ?? null],
      2
    )
    const head = this.#reader(0, data)
    const starts = new Map<number, number>()
    for (let i = 0; i < count! && head.at < first!; i++) {
      this.#budget.spend("values")
      starts.set(natural(head.word()), first! + natural(head.word()))
    }
    const pack = { data, starts }
    this.#packs.set(number, pack)
    return pack
  }

  #packed(number: number, id: number): Value {
    const { data, starts } = this.#pack(number)
    const start = starts.get(id)
    return start === undefined ? null : this.#reader(start, data).value()
  }

  /** The value itself, also if this only refers to it. */
  #get(value: Value): Value {
    for (let i = 0; i < limits.depth && isRef(value); i++) {
      const { ref } = value
      let found = this.#known.get(ref)
      if (found === undefined) {
        const place = this.#places.get(ref)
        if (!place) return null
        found =
          "at" in place
            ? this.#object(place.at).value
            : this.#packed(place.pack, ref)
        this.#known.set(ref, found)
      }
      value = found
    }
    return value
  }
  #map(value: Value | undefined): Dictionary {
    const found = this.#get(value ?? null)
    return found instanceof Map ? found : new Map()
  }
  #list(value: Value | undefined): Value[] {
    const found = this.#get(value ?? null)
    return Array.isArray(found) ? found : []
  }

  /** The pages in order, with the numbers of their objects. */
  #pages(): { id: number; entries: Dictionary; box: number[] }[] {
    const pages: { id: number; entries: Dictionary; box: number[] }[] = []
    const seen = new Set<number>()
    const visit = (value: Value, box: Value | undefined, depth: number) => {
      this.#budget.spend("values")
      if (!isRef(value) || seen.has(value.ref) || depth > limits.depth) return
      seen.add(value.ref)
      const entries = this.#map(value)
      const own = entries.get("MediaBox") ?? box
      if (entries.has("Kids")) {
        for (const kid of this.#list(entries.get("Kids"))) {
          visit(kid, own, depth + 1)
        }
      } else if (pages.length < limits.pages) {
        const sides = this.#list(own).map((side) => this.#get(side))
        pages.push({ id: value.ref, entries, box: numbers(sides, 4) })
      }
    }
    visit(this.#map(this.#root).get("Pages") ?? null, undefined, 0)
    return pages
  }

  /** Every named place, from the tree of names or the older list. */
  *#destinations(): Generator<[string, Value]> {
    const root = this.#map(this.#root)
    for (const [name, value] of this.#map(root.get("Dests")))
      yield [name, value]
    const waiting = [this.#map(root.get("Names")).get("Dests") ?? null]
    let count = 0
    for (let i = 0; i < waiting.length; i++) {
      const node = this.#map(waiting[i])
      for (const kid of this.#list(node.get("Kids"))) {
        this.#budget.spend("values")
        if (waiting.length < limits.links) waiting.push(kid)
      }
      const names = this.#list(node.get("Names"))
      for (let k = 0; k + 1 < names.length; k += 2) {
        if (++count > limits.links) return
        const name = names[k]!
        if (isText(name)) yield [name.text, names[k + 1]!]
      }
    }
  }

  links(): PdfLinks {
    const pages = this.#pages()
    const found: PdfLinks = new Map()
    const on = (page: number) => {
      let links = found.get(page)
      if (!links) found.set(page, (links = { links: [], destinations: [] }))
      return links
    }
    const wanted = new Set<string>()
    let [count, texts] = [0, 0]
    for (const [page, { entries, box }] of pages.entries()) {
      for (const value of this.#list(entries.get("Annots"))) {
        if (++count > limits.links) return found
        const note = this.#map(value)
        const to = note.get("Subtype") === "/Link" ? this.#target(note) : null
        const text = !to ? "" : "url" in to ? to.url : to.destination
        if (!to || text.length > limits.text) continue
        texts += text.length
        if (texts > limits.texts) return found
        const sides = numbers(this.#list(note.get("Rect")), 4)
        const [left, right] = [sides[0]!, sides[2]!].sort((a, b) => a - b)
        const [low, high] = [sides[1]!, sides[3]!].sort((a, b) => a - b)
        if ("destination" in to) wanted.add(to.destination)
        on(page).links.push({
          box: {
            x: left! - box[0]!,
            y: box[3]! - high!,
            width: right! - left!,
            height: high! - low!,
          },
          to,
        })
      }
    }

    const numberOf = new Map(pages.map(({ id }, page) => [id, page]))
    for (const [name, value] of this.#destinations()) {
      // Each name once, as the first one is the one that counts.
      if (!wanted.delete(name)) continue
      const entry = this.#get(value)
      const place = this.#list(entry instanceof Map ? entry.get("D") : entry)
      const page = isRef(place[0] ?? null)
        ? numberOf.get((place[0] as { ref: number }).ref)
        : undefined
      if (page === undefined) continue
      const { box } = pages[page]!
      const [kind, a, b] = [place[1], place[2], place[3]]
      const isPoint = kind === "/XYZ"
      const x = isPoint && typeof a === "number" ? a - box[0]! : 0
      const top = isPoint ? b : kind === "/FitH" || kind === "/FitBH" ? a : null
      const y = typeof top === "number" ? box[3]! - top : 0
      on(page).destinations.push({ name, x, y })
    }
    return found
  }

  #target(note: Dictionary): PageLinks["links"][number]["to"] | null {
    const action = this.#map(note.get("A"))
    const url = this.#get(action.get("URI") ?? null)
    if (action.get("S") === "/URI" && isText(url)) return { url: url.text }
    if (action.size > 0 && action.get("S") !== "/GoTo") return null
    const name = this.#get(action.get("D") ?? note.get("Dest") ?? null)
    if (isText(name)) return { destination: name.text }
    return typeof name === "string" ? { destination: name.slice(1) } : null
  }
}

/** Also refuses what is not a word, or this would never get on. */
function natural(word: string): number {
  if (!/^\d{1,15}$/.test(word)) throw new Unreadable()
  return Number(word)
}

function numbers(value: Value, count: number): number[] {
  if (!Array.isArray(value) || value.length < count) throw new Unreadable()
  return value.slice(0, count).map((item) => {
    if (typeof item !== "number") throw new Unreadable()
    return item
  })
}

function unpack(data: Uint8Array, budget: Budget): Uint8Array {
  const parts: Uint8Array[] = []
  let size = 0
  // It can be empty blocks, which never become anything.
  budget.spend("scanned", data.length)
  const stream = new Unzlib((part) => {
    size += part.length
    budget.spend("bytes", part.length)
    parts.push(part)
  })
  try {
    // In pieces, so that it can stop in time.
    for (let at = 0; at < data.length; at += 65_536) {
      const isLast = at + 65_536 >= data.length
      stream.push(data.subarray(at, at + 65_536), isLast)
    }
  } catch {
    throw new Unreadable()
  }
  const all = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    all.set(part, at)
    at += part.length
  }
  return all
}
