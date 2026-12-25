import type {
  PageBox,
  PageLocation,
  SourceLocation,
} from "@unitex/compiler-api"

/*
 * Reads what TeX recorded with `-synctex=1`. The format is described in
 * synctex(5), and the official reader is `synctex_parser.c`. Both are in TeX
 * Live's sources, in `texk/web2c/synctexdir`. The rules below follow that
 * reader's behaviour, but no code comes from it.
 *
 * Each page is a tree of boxes that hold glue, kerns, rules and the like. Every
 * record has a place on the page and the file and line that TeX was reading
 * when it made the node. Characters are not recorded: a word is only the space
 * between two records.
 */

export interface SynctexContext {
  /** The project's folder in the paths that TeX saw. */
  root: string
  /**
   * Paths of the project's files. Only these are ever returned, so that a file
   * that TeX wrote itself, such as `main.toc`, does not pass for one of them.
   */
  files: Iterable<SourceLocation["path"]>
}

export interface Synctex {
  /** Where a line ended up, best place first. Empty if nowhere. */
  sourceToPage(location: SourceLocation): PageBox[]
  /** Null if there is no such page, or nothing in it is from the project. */
  pageToSource(location: PageLocation): SourceLocation | null
}

/** The data is no SyncTeX data, or too large. */
export class SynctexError extends Error {
  override readonly name = "SynctexError"
}

/** A book of 300 pages has about 6 MB and 160,000 records. */
const maxBytes = 128 * 1024 * 1024
const maxRecords = 4_000_000
/** File names and settings, and pages. */
const maxNames = 100_000
/** No line in a real file is longer than a path with its `Input:1:`. */
const maxLine = 16 * 1024

/** In TeX's scaled points. PDF counts in big points. */
const spPerBigPoint = (65536 * 72.27) / 72

/** Records by their first character, as character codes. */
const code = (character: string) => character.charCodeAt(0)
const beginPage = code("{")
const endPage = code("}")
const beginForm = code("<")
const endForm = code(">")
const beginVbox = code("[")
const endVbox = code("]")
const beginHbox = code("(")
const endHbox = code(")")
const emptyVbox = code("v")
const emptyHbox = code("h")
const kern = code("k")
const glue = code("g")
const rule = code("r")
const math = code("$")
const boundary = code("x")

/** Columns of numbers, because a million objects would take ten times as much. */
class Records {
  size = 0
  kind = new Uint8Array(1024)
  /** Index into the project's files, or -1 for any other file. */
  file = new Int32Array(1024)
  line = new Int32Array(1024)
  left = new Int32Array(1024)
  right = new Int32Array(1024)
  top = new Int32Array(1024)
  bottom = new Int32Array(1024)
  /** 1 if its line is not where the text beside it is from. */
  unsure = new Uint8Array(1024)
  /** The box that holds it, or -1. */
  parent = new Int32Array(1024)
  /** For a box, the first record after its contents. */
  end = new Int32Array(1024)
  /**
   * The line of text it is in: the outermost box that it reaches through
   * horizontal boxes only. The record itself if a vertical box holds it.
   */
  row = new Int32Array(1024)

  add(kind: number, file: number, line: number, parent: number) {
    if (this.size === maxRecords) throw new SynctexError("Too many records")
    if (this.size === this.kind.length) this.resize(this.size * 2)
    const at = this.size++
    this.kind[at] = kind
    this.file[at] = file
    this.line[at] = line
    this.parent[at] = parent
    this.end[at] = at + 1
    this.row[at] =
      parent >= 0 && this.kind[parent] === beginHbox ? this.row[parent]! : at
    return at
  }

  resize(length: number) {
    const copy = <T extends Uint8Array | Int32Array>(
      from: Uint8Array | Int32Array,
      to: T
    ) => {
      to.set(from.subarray(0, this.size))
      return to
    }
    const ints = (from: Int32Array) => copy(from, new Int32Array(length))
    this.kind = copy(this.kind, new Uint8Array(length))
    this.unsure = copy(this.unsure, new Uint8Array(length))
    this.file = ints(this.file)
    this.line = ints(this.line)
    this.left = ints(this.left)
    this.right = ints(this.right)
    this.top = ints(this.top)
    this.bottom = ints(this.bottom)
    this.parent = ints(this.parent)
    this.end = ints(this.end)
    this.row = ints(this.row)
  }
}

type Path = SourceLocation["path"]
/** `number` counts from 1. Its records are `start` up to, but without, `end`. */
type Page = { number: number; start: number; end: number }

/** How many lines away to look for one that printed something. */
const maxFar = 50
/** One line can fill many, if it holds a chapter or calls a macro. */
const maxPlaces = 1000

/** Reads numbers from one line, each behind the separator before it. */
class Numbers {
  readonly bytes: Uint8Array
  readonly end: number
  at: number

  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes
    this.at = start
    this.end = end
  }

  next() {
    let { at } = this
    const { bytes, end } = this
    if (bytes[at] === colon || bytes[at] === comma) at++
    const negative = bytes[at] === minus
    if (negative) at++
    const first = at
    let value = 0
    for (; at < end && bytes[at]! >= zero && bytes[at]! <= nine; at++)
      value = value * 10 + bytes[at]! - zero
    this.at = at
    if (at === first || value > maxNumber) return NaN
    return negative ? -value : value
  }
}
const colon = code(":")
const comma = code(",")
const minus = code("-")
const equals = code("=")
const zero = code("0")
const nine = code("9")
/** TeX's largest dimension. The sum of two still fits into an `Int32Array`. */
const maxNumber = 2 ** 30 - 1

const inputLine = code("I")

class Parser {
  readonly records = new Records()
  /** First record of each page by its number, which counts from 1. */
  readonly pages = new Map<number, Page>()
  readonly paths: Path[]
  /** By the tag that stands for the file in the records. */
  readonly tags = new Map<number, number>()
  readonly resolve: (name: string) => number
  settings = { magnification: 1000, unit: 1, x: 0, y: 0 }
  valid = false
  private names = 0

  private page: Page | null = null
  /** The innermost open box, or -1. */
  private box = -1
  private forms = 0
  private lastV = 0

  constructor({ root, files }: SynctexContext) {
    this.paths = [...files]
    this.resolve = resolver(root, this.paths)
  }

  read(bytes: Uint8Array, start: number, end: number) {
    if (!this.valid) {
      if (!text(bytes, start, end).startsWith("SyncTeX Version:"))
        throw new SynctexError("Not SyncTeX data")
      this.valid = true
      return
    }
    const kind = bytes[start]!
    if (kind === inputLine) this.readInput(this.name(bytes, start, end))
    else if (kind === beginForm) this.forms++
    else if (kind === endForm) this.forms = Math.max(0, this.forms - 1)
    else if (this.forms) return
    else if (kind === beginPage) {
      this.closePage()
      const number = new Numbers(bytes, start + 1, end).next()
      if (!(number >= 1) || this.pages.has(number)) return
      if (this.pages.size === maxNames) throw new SynctexError("Too many pages")
      const { size } = this.records
      this.page = { number, start: size, end: size }
      this.pages.set(number, this.page)
    } else if (kind === endPage) this.closePage()
    else if (this.page) this.readRecord(kind, bytes, start, end)
    else if (!this.pages.size) this.readSetting(this.name(bytes, start, end))
  }

  closePage() {
    while (this.box >= 0) this.closeBox()
    const { page, records } = this
    if (!page) return
    page.end = records.size
    // What TeX adds while it ships a page, such as the page number, has the line
    // that it had reached by then. So has the page's outermost box. Text can be
    // from that line too: it is, if it has glue beside that of other lines.
    const { kind, file, line, unsure, row } = records
    const isShipped = (i: number) =>
      line[i] === line[page.start] && file[i] === file[page.start]
    const mixed = new Uint8Array(page.end - page.start)
    for (let i = page.start; i < page.end; i++)
      if (!isFull(kind[i]!) && !unsure[i] && !isShipped(i))
        mixed[row[i]! - page.start] = 1
    for (let i = page.start; i < page.end; i++)
      if (isShipped(i) && !(kind[i] === glue && mixed[row[i]! - page.start]))
        unsure[i] = 1
    this.page = null
  }

  private name(bytes: Uint8Array, start: number, end: number) {
    if (++this.names > maxNames) throw new SynctexError("Too many names")
    return text(bytes, start, end)
  }

  private readInput(text: string) {
    const match = /^Input:(\d+):(.+)$/.exec(text)
    if (match) this.tags.set(Number(match[1]), this.resolve(match[2]!))
  }

  private readSetting(line: string) {
    const match = /^(Magnification|Unit|X Offset|Y Offset):(-?\d+)$/.exec(line)
    if (!match) return
    const value = Number(match[2])
    if (Math.abs(value) > maxNumber) return
    if (match[1] === "X Offset") this.settings.x = value
    else if (match[1] === "Y Offset") this.settings.y = value
    else if (value > 0)
      this.settings[match[1] === "Unit" ? "unit" : "magnification"] = value
  }

  private readRecord(
    kind: number,
    bytes: Uint8Array,
    start: number,
    end: number
  ) {
    const { records } = this
    if (kind === endHbox || kind === endVbox) {
      if (this.box >= 0) this.closeBox()
      return
    }
    const isBox = kind === beginHbox || kind === beginVbox
    const hasSize =
      isBox || kind === emptyHbox || kind === emptyVbox || kind === rule
    if (
      !hasSize &&
      kind !== kern &&
      kind !== glue &&
      kind !== math &&
      kind !== boundary
    )
      return

    const numbers = new Numbers(bytes, start + 1, end)
    const tag = numbers.next()
    const line = numbers.next()
    if (bytes[numbers.at] === comma) numbers.next() // A column, never set by TeX.
    const h = numbers.next()
    let v = this.lastV
    if (bytes[numbers.at + 1] === equals) numbers.at += 2
    else v = numbers.next()
    const width = hasSize || kind === kern ? numbers.next() : 0
    const height = hasSize ? numbers.next() : 0
    const depth = hasSize ? numbers.next() : 0
    if (Number.isNaN(tag + line + h + v + width + height + depth)) return
    this.lastV = v

    // A kern is recorded where it ends, and everything else where it starts.
    const other = kind === kern ? h - width : h + width
    const left = Math.min(h, other)
    const right = Math.max(h, other)
    const top = v - Math.abs(height)
    const bottom = v + Math.abs(depth)
    // Rules can be far larger than what is seen of them.
    if (!isBox && kind !== rule) this.widen(this.box, left, right, top, bottom)
    // It marks the end of a word, but its line can be that of the word before.
    if (kind === boundary) return

    const file = line > 0 ? (this.tags.get(tag) ?? -1) : -1
    const at = records.add(kind, file, line, this.box)
    records.left[at] = left
    records.right[at] = right
    records.top[at] = top
    records.bottom[at] = bottom
    if (isBox) this.box = at
  }

  private closeBox() {
    const { records, box } = this
    const { kind, parent, left, right, top, bottom } = records
    records.end[box] = records.size
    this.box = parent[box]!
    if (kind[box] !== beginHbox) return
    this.widen(this.box, left[box]!, right[box]!, top[box]!, bottom[box]!)
    if (records.size === box + 1) kind[box] = emptyHbox

    // The space that fills the last line of a paragraph has the line where the
    // paragraph ended, such as the empty one below it.
    let first = records.size
    while (
      first > box + 1 &&
      parent[first - 1] === box &&
      !isFull(kind[first - 1]!) &&
      records.line[first - 1] === records.line[box] &&
      right[first - 1] === right[box]
    )
      first--
    if (records.line[first - 1]! < records.line[box]! && first > box + 1)
      records.unsure.fill(1, first, records.size)
  }

  /**
   * Makes a horizontal box as large as what is in it. TeX often gives a box no
   * width to let its text stand out, as for the numbers in the margin.
   */
  private widen(
    box: number,
    left: number,
    right: number,
    top: number,
    bottom: number
  ) {
    const { records } = this
    if (box < 0 || records.kind[box] !== beginHbox) return
    records.left[box] = Math.min(records.left[box]!, left)
    records.right[box] = Math.max(records.right[box]!, right)
    records.top[box] = Math.min(records.top[box]!, top)
    records.bottom[box] = Math.max(records.bottom[box]!, bottom)
  }
}

/** Finds the project's files under the names that TeX gave them. */
function resolver(root: string, paths: Path[]) {
  const isWindows = /^[a-z]:/i.test(root)
  const normalize = (path: string) => {
    const names: string[] = []
    for (const name of path.replaceAll("\\", "/").split("/")) {
      if (name === "..") names.pop()
      else if (name && name !== ".") names.push(name)
    }
    const normal = names.join("/").normalize("NFC")
    return isWindows ? normal.toLowerCase() : normal
  }
  const index = new Map(paths.map((path, at) => [normalize(path), at]))
  const folders = [normalize(root)]
  return (raw: string) => {
    const name = raw.replaceAll('"', "")
    const path = normalize(name)
    if (!/^([a-z]:)?[/\\]/i.test(name)) return index.get(path) ?? -1
    // TeX puts the real path of its working folder, which is the root, in front
    // of `./main.tex`. That is another path if the root is a symbolic link.
    const real = /^(.*?)[/\\]\.[/\\]/.exec(name)
    if (real && folders.length === 1) folders.push(normalize(real[1]!))
    for (const folder of folders) {
      if (!folder) return index.get(path) ?? -1
      if (path.startsWith(folder + "/"))
        return index.get(path.slice(folder.length + 1)) ?? -1
    }
    return -1
  }
}

const isFull = (kind: number) => kind === beginHbox || kind === beginVbox

class Reader implements Synctex {
  private readonly records: Records
  private readonly pages: Page[]
  private readonly paths: Path[]
  /** Scaled points per unit of the records, and the page's corner in those. */
  private readonly unit: number
  private readonly x: number
  private readonly y: number
  /** For each file, the first record of each line. */
  private readonly first: Map<number, number>[]
  /** For each record, the next one of the same line, or -1. */
  private readonly next: Int32Array

  constructor({ records, pages, paths, settings }: Parser) {
    this.records = records
    this.pages = [...pages.values()]
    this.paths = paths
    this.unit = (settings.unit * settings.magnification) / 1000
    this.x = settings.x * settings.unit
    this.y = settings.y * settings.unit
    this.first = paths.map(() => new Map<number, number>())
    this.next = new Int32Array(records.size).fill(-1)
    for (let i = records.size - 1; i >= 0; i--) {
      const lines = this.first[records.file[i]!]
      if (!lines || records.unsure[i] || isFull(records.kind[i]!)) continue
      this.next[i] = lines.get(records.line[i]!) ?? -1
      lines.set(records.line[i]!, i)
    }
  }

  sourceToPage(location: SourceLocation): PageBox[] {
    const lines = this.first[this.paths.indexOf(location.path)]
    if (!lines) return []
    // Many lines print nothing themselves, so take the nearest that does.
    let start = lines.get(location.line)
    for (let far = 1; start === undefined && far <= maxFar; far++)
      start = lines.get(location.line + far) ?? lines.get(location.line - far)
    // Such as a document of one line.
    if (start === undefined) start = this.shipped(location)
    const boxes = new Map<number, number>()
    for (let i = start; i >= 0 && boxes.size < maxPlaces; i = this.next[i]!) {
      const box = this.records.row[i]!
      boxes.set(box, (boxes.get(box) ?? 0) + 1)
    }
    // The start of the text is the best place, but not a stray record before it.
    const most = Math.max(...boxes.values())
    return [...boxes]
      .sort((a, b) => Number(b[1] * 2 >= most) - Number(a[1] * 2 >= most))
      .map(([box]) => this.toPage(box))
  }

  /** A record of this very line, from while TeX shipped a page. */
  private shipped(location: SourceLocation) {
    const { file, line, unsure, kind, size } = this.records
    const wanted = this.paths.indexOf(location.path)
    for (let i = 0; i < size; i++)
      if (unsure[i] && line[i] === location.line && file[i] === wanted)
        if (!isFull(kind[i]!)) return i
    return -1
  }

  private toPage(record: number): PageBox {
    const { left, right, top, bottom } = this.records
    const { unit } = this
    const toBigPoints = unit / spPerBigPoint
    let low = 0
    let high = this.pages.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (record < this.pages[middle]!.end) high = middle
      else low = middle + 1
    }
    return {
      page: this.pages[low]!.number - 1,
      x: (left[record]! + this.x / unit) * toBigPoints,
      y: (top[record]! + this.y / unit) * toBigPoints,
      width: (right[record]! - left[record]!) * toBigPoints,
      height: (bottom[record]! - top[record]!) * toBigPoints,
    }
  }

  pageToSource(location: PageLocation): SourceLocation | null {
    const page = this.pages.find((p) => p.number === location.page + 1)
    if (!page || page.start === page.end) return null
    const x = (location.x * spPerBigPoint - this.x) / this.unit
    const y = (location.y * spPerBigPoint - this.y) / this.unit
    return this.inProject(this.recordAt(page, x, y))
  }

  /** The record that best tells the source of what is at this point. */
  private recordAt(page: Page, x: number, y: number) {
    const { records } = this
    const { kind, line, unsure, left, right, top, bottom, parent, end } =
      records
    // The smallest horizontal box around the point, or else the whole page.
    let area = Infinity
    let from = page.start
    let to = page.end
    for (let i = page.start; i < page.end; i++) {
      if (kind[i] !== beginHbox) continue
      if (x < left[i]! || x > right[i]! || y < top[i]! || y > bottom[i]!)
        continue
      const size = (right[i]! - left[i]!) * (bottom[i]! - top[i]!)
      if (size > area) continue
      area = size
      from = i
      to = end[i]!
    }

    // In there, the nearest record. Its box is the line of text. It can be a
    // smaller one than above if the point is between the lines of a column.
    let nearest = this.nearest(from, to, x, y)
    if (nearest < 0) nearest = this.nearest(page.start, page.end, x, y)
    // A document of one line has nothing but the line where it was shipped.
    if (nearest < 0) return page.start
    const box = parent[nearest]!
    if (box < 0 || kind[box] !== beginHbox) return nearest

    // Then its neighbours on both sides of the point.
    let before = -1
    let after = -1
    for (let i = box + 1; i < end[box]!; i++) {
      if (unsure[i] || isFull(kind[i]!)) continue
      if (right[i]! <= x) {
        if (before < 0 || right[i]! >= right[before]!) before = i
      } else if (left[i]! >= x && (after < 0 || left[i]! < left[after]!))
        after = i
    }
    if (after < 0) return before < 0 ? nearest : before
    // The space behind a word is from the same line as the word, but the space
    // before it can be the end of the line above. The space at the end of a
    // paragraph or table cell is the exception, and its line is that of the box.
    const isEnd = before >= 0 && line[after] === line[box]
    return isEnd && line[before]! < line[after]! ? before : after
  }

  private nearest(from: number, to: number, x: number, y: number) {
    const { kind, unsure, left, right, top, bottom, parent } = this.records
    let nearest = -1
    let distance = Infinity
    for (let i = from; i < to; i++) {
      if (unsure[i] || isFull(kind[i]!)) continue
      // Glue has no height, but the text beside it is as high as their box.
      const box = parent[i]!
      const high = box >= 0 && kind[box] === beginHbox ? box : i
      const far =
        Math.max(left[i]! - x, x - right[i]!, 0) +
        Math.max(top[high]! - y, y - bottom[high]!, 0)
      if (far >= distance) continue
      distance = far
      nearest = i
    }
    return nearest
  }

  /**
   * Where a record is from. For one from a file that TeX wrote, such as a line
   * of the bibliography, that is the last place in the project before it.
   */
  private inProject(record: number): SourceLocation | null {
    const { file, line, unsure, kind, size } = this.records
    const known = (i: number) =>
      file[i]! >= 0 && !unsure[i] && !isFull(kind[i]!)
    let at = record
    if (file[at]! < 0) {
      while (at >= 0 && !known(at)) at--
      if (at < 0) for (at = record; at < size && !known(at);) at++
      if (at === size) return null
    }
    return { path: this.paths[file[at]!]!, line: line[at]! }
  }
}

/** Rejects with a `SynctexError`. Of a file that breaks off, it reads the rest. */
export async function readSynctex(
  data: Uint8Array,
  context: SynctexContext
): Promise<Synctex> {
  const parser = new Parser(context)
  let rest = new Uint8Array(0)
  let size = 0
  for await (const chunk of unpack(data)) {
    size += chunk.length
    if (size > maxBytes) throw new SynctexError("Too large")
    let bytes = chunk
    if (rest.length) {
      bytes = new Uint8Array(rest.length + chunk.length)
      bytes.set(rest)
      bytes.set(chunk, rest.length)
    }
    let start = 0
    for (;;) {
      const end = bytes.indexOf(10, start)
      if (end < 0) break
      parser.read(bytes, start, end)
      start = end + 1
    }
    rest = bytes.slice(start)
    if (rest.length > maxLine) throw new SynctexError("Not SyncTeX data")
  }
  if (!parser.valid) throw new SynctexError("Not SyncTeX data")
  parser.closePage()
  return new Reader(parser)
}

async function* unpack(data: Uint8Array): AsyncGenerator<Uint8Array> {
  if (data[0] !== 0x1f || data[1] !== 0x8b) {
    yield data
    return
  }
  const reader = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .getReader()
  try {
    for (;;) {
      const part = await reader.read().catch(() => null)
      if (!part || part.done) return
      yield part.value
    }
  } finally {
    // Also when the caller stops in the middle, or it would unpack the rest.
    await reader.cancel().catch(() => {})
  }
}

const decoder = new TextDecoder()
const text = (bytes: Uint8Array, start: number, end: number) =>
  decoder.decode(bytes.subarray(start, end)).trimEnd()
