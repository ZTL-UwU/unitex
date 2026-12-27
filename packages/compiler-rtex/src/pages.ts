import type {
  DrawnFont,
  DrawnImage,
  DrawnPage,
  DrawnPart,
  PageRange,
  Preview,
} from "@unitex/compiler-api"
import {
  type DisplayList,
  fontPreparer,
  fontsOf,
  isDrawable,
  type JumpSource,
  readDisplayList,
  type SourceUnit,
  spPerPoint,
  tags,
} from "@unitex/compiler-api/display-list/driver"

import type { Fragment, LayoutEvent, UnitEvent } from "./core.ts"
import { sha256 } from "./sha256.ts"
import { StorageFull } from "./store.ts"
import { TexliveError } from "./texlive.ts"
import type { PageLinks, PdfLinks } from "./pdf-links.ts"

type DrawnPreview = Extract<Preview, { kind: "drawn-pages" }>

/** Where the pages find the files that their lists name. */
export interface PageFiles {
  read(path: string): Uint8Array<ArrayBuffer> | null
  /** Its path in the engine, and something that changes when the file does. */
  find(name: string): { path: string; stamp: number } | null
  /** The path of a file of TeX Live, by its name alone. */
  search(name: string): string | null
}

/** What a list needs to be shown. Null if only the PDF shows it right. */
type Look = {
  fonts: string[]
  images: DrawnPart["images"]
} | null

/** Where a line is, in the list's own unit. */
interface Place {
  x: number
  y: number
  width: number
  height: number
  depth: number
  unit: number | null
}

interface Page {
  list: Uint8Array<ArrayBuffer>
  look: Look | undefined
  places: Place[] | undefined
  links: PageLinks | undefined
  /** Goes up whenever the page looks different. */
  version: number
}

/** A unit as it is since the last layout, over the lines it had there. */
interface LiveUnit {
  /** Null if nothing is left of it. */
  list: Uint8Array<ArrayBuffer> | null
  look: Exclude<Look, null>
  revision: number
  fragments: Fragment[]
}

/** Two places are the same up to this distance, as rounding can move them. */
const near = 64
/** Pages that go out together when they are not in view. */
const batch = 20
const mapFile = "/texmf-dist/fonts/map/pdftex/updmap/pdftex.map"

/** The pages of a document, and what the viewer has of them. */
export class Pages {
  readonly #files: PageFiles
  #prepare!: ReturnType<typeof fontPreparer>
  #fonts = new Map<string, DrawnFont>()
  readonly #images = new Map<string, DrawnImage["type"] | null>()
  #pages: Page[] = []
  #placements = new Map<number, Fragment[]>()
  readonly #live = new Map<number, LiveUnit>()
  /** The pages are from before the core started again, and so are their units. */
  #isOld = false
  /** Of the latest layout. The number tells it from the ones before. */
  #pdf: { path: string; version: number } | null = null
  #pdfCount = 0
  #lastVersion = 0
  #sent = {
    versions: new Map<number, number>(),
    fonts: new Set<string>(),
    images: new Set<string>(),
    /** Pages that it shows from the PDF. */
    fromPdf: new Set<number>(),
    pdf: -1,
    pdfHash: "",
    isComplete: false,
  }
  /** The next preview has to be complete in itself. */
  #isFull = true

  constructor(files: PageFiles) {
    this.#files = files
    this.forgetFonts()
  }

  get count() {
    return this.#pages.length
  }

  /** A font of the project has changed. */
  forgetFonts() {
    const { read, find, search } = this.#files
    this.#fonts = new Map()
    this.#isFull = true
    this.#prepare = fontPreparer({
      map: async () =>
        new TextDecoder("latin1").decode(read(mapFile) ?? undefined),
      read: async (name) => {
        const path = name.includes("/") ? find(name)?.path : search(name)
        return path === undefined || path === null ? null : read(path)
      },
    })
    for (const page of this.#pages) page.look = undefined
  }

  /** The next preview is for a viewer that has nothing. */
  startAgain() {
    this.#isFull = true
  }

  /**
   * The core starts again. The pages stay until its first layout, but it numbers
   * units and revisions anew, so nothing that comes now belongs to them.
   */
  restart() {
    this.#isOld = true
    this.#live.clear()
    this.#placements.clear()
  }

  #touch(number: number) {
    const page = this.#pages[number]
    if (page) page.version = ++this.#lastVersion
  }

  /**
   * A glimpse of a long first pass. Use a separate viewer state so the first
   * layout replaces it in full, even after cancellation. Stop at the first
   * page that needs the PDF or a file that has not arrived yet.
   */
  async opening(
    lists: Uint8Array<ArrayBuffer>[]
  ): Promise<DrawnPreview | null> {
    const first = new Pages(this.#files)
    // The first layout needs the same fonts. Those that could not be prepared are
    // not here, because their files may come with the end of the run.
    first.#fonts = this.#fonts
    for (const list of lists) {
      const display = read(list)
      if (!display?.isPage) break
      const look = await first.#look(display)
      if (!look) break
      first.#pages.push({
        list,
        look,
        places: undefined,
        links: undefined,
        version: ++this.#lastVersion,
      })
    }
    return first.next(undefined, false)
  }

  /** Takes over a finished run, which has read the text of `revision`. */
  layout(
    { pages_changed, pages_total, placements }: LayoutEvent,
    lists: Uint8Array<ArrayBuffer>[],
    links: PdfLinks | null,
    pdf: string,
    revision: number
  ) {
    const before = this.#livePages()
    this.#isOld = false
    this.#pages.length = Math.min(this.#pages.length, pages_total)
    for (const [i, { page }] of pages_changed.entries()) {
      this.#pages[page - 1] = {
        list: lists[i]!,
        look: undefined,
        places: undefined,
        links: undefined,
        version: ++this.#lastVersion,
      }
    }
    const isNewPdf = !this.#hasSent(pdf)
    this.#pdf = {
      path: pdf,
      version: isNewPdf ? ++this.#pdfCount : this.#sent.pdf,
    }
    const stamps = new Map<string, boolean>()
    const isThere = ({ id }: DrawnPart["images"][number]) => {
      if (!stamps.has(id)) stamps.set(id, this.#hasImage(id))
      return stamps.get(id)!
    }
    for (const [number, page] of this.#pages.entries()) {
      const now = links?.get(number)
      const isSame = JSON.stringify(now) === JSON.stringify(page.links)
      page.links = now
      // A list only has the name of an image, so it stays the same with a new one.
      const isStale = page.look && !page.look.images.every(isThere)
      // The new PDF replaces the one that shows this page. By now it may do
      // without, such as when a font could not be loaded before.
      const isInPdf = isNewPdf && page.look === null
      if (isStale || isInPdf) page.look = undefined
      if (!isSame || isStale || isInPdf) {
        this.#touch(number)
      }
    }

    this.#placements = new Map(
      placements.map(({ par_id, fragments }) => [par_id, fragments])
    )
    for (const [unit, live] of this.#live) {
      const place = this.#placements.get(unit)
      if (live.revision <= revision) this.#live.delete(unit)
      else if (place) live.fragments = moved(live.fragments, place)
    }
    for (const page of new Set([...before, ...this.#livePages()])) {
      this.#touch(page)
    }
  }

  /** Whether the file is still the one that an image was made from. */
  #hasImage(id: string): boolean {
    const at = id.lastIndexOf("#")
    return this.#files.find(id.slice(0, at))?.stamp === Number(id.slice(at + 1))
  }

  /** Whether the viewer has just this PDF, and needs it. */
  #hasSent(path: string): boolean {
    const { pdfHash } = this.#sent
    if (!pdfHash || this.#pages.every(({ look }) => look !== null)) return false
    const data = this.#files.read(path)
    return data !== null && hashOf(data) === pdfHash
  }

  #pagesOf(unit: number): number[] {
    const fragments = [
      ...(this.#placements.get(unit) ?? []),
      ...(this.#live.get(unit)?.fragments ?? []),
    ]
    return fragments.map(({ page }) => page - 1)
  }
  #livePages(): Set<number> {
    return new Set(
      [...this.#live.keys()].flatMap((unit) => this.#pagesOf(unit))
    )
  }

  /**
   * Shows a unit that was typeset on its own. False if that is not possible, so
   * it needs a full run.
   */
  async unit(
    { par_id, fragments, versions }: UnitEvent,
    list: Uint8Array<ArrayBuffer>
  ): Promise<boolean> {
    const revision = versions.source_revision
    let look: Look = { fonts: [], images: [] }
    if (fragments.length > 0) {
      const display = read(list)
      // It says that there is an image, but not which one.
      if (
        !display ||
        display.lines.some(hasImage) ||
        hasImage({ items: display.other })
      ) {
        return false
      }
      look = await this.#look(display)
      if (!look) return false
    }
    const before = this.#pagesOf(par_id)
    this.#live.set(par_id, {
      list: fragments.length > 0 ? list : null,
      look,
      revision,
      fragments,
    })
    // They will come with their own pages.
    if (this.#isOld) return true
    for (const page of new Set([...before, ...this.#pagesOf(par_id)])) {
      this.#touch(page)
    }
    return true
  }

  async #look(list: DisplayList | null): Promise<Look> {
    if (!list || !isDrawable(list)) return null
    try {
      return await this.#findLook(list)
    } catch (error) {
      // Without a connection or space for fonts, the PDF still shows the page.
      if (error instanceof TexliveError) return null
      if (error instanceof StorageFull) return null
      throw error
    }
  }

  async #findLook(list: DisplayList): Promise<Look> {
    const fonts = fontsOf(list)
    for (const [key, font] of fonts) {
      if (this.#fonts.has(key)) continue
      const prepared = await this.#prepare(font)
      if (!prepared) return null
      this.#fonts.set(key, { key, ...prepared })
    }
    const images: DrawnPart["images"] = []
    for (const [index, { file, page }] of list.images) {
      const found = this.#files.find(file)
      if (!found) return null
      const id = `${found.path}#${found.stamp}`
      let type = this.#images.get(id)
      if (type === undefined) {
        type = typeOf(this.#files.read(found.path))
        this.#images.set(id, type)
      }
      if (!type) return null
      images.push({ index, id, page: Math.max(page, 1) })
    }
    return { fonts: [...fonts.keys()], images }
  }

  #places(page: Page): Place[] {
    page.places ??= (read(page.list)?.lines ?? []).map(
      ({ x, baseline: y, width, height, depth, unit }) => ({
        x,
        y,
        width,
        height,
        depth,
        unit,
      })
    )
    return page.places
  }

  /** The lines of a unit in the list of a page, by their number. */
  #linesOf(unit: number, number: number): number[] {
    const page = this.#pages[number]
    const wanted = (this.#placements.get(unit) ?? [])
      .filter(({ page }) => page === number + 1)
      .flatMap(({ xs, baselines }) =>
        baselines.map((y, i) => ({ x: xs[i]!, y }))
      )
    if (!page || wanted.length === 0) return []
    return this.#places(page).flatMap(({ x, y }, line) =>
      wanted.some((at) => isNear(at.y, y) && isNear(at.x, x)) ? [line] : []
    )
  }

  /** The units that lie over the list of a page. */
  #over(number: number) {
    const hidden: number[] = []
    const parts: (DrawnPart & { unit: number })[] = []
    if (this.#isOld) return { hidden, parts }
    for (const [unit, { list, look, fragments }] of this.#live) {
      hidden.push(...this.#linesOf(unit, number))
      const rows = fragments
        .filter(({ page }) => page === number + 1)
        .flatMap(({ first_line, xs, baselines }) =>
          baselines.map((y, i) => ({ line: first_line - 1 + i, x: xs[i]!, y }))
        )
      if (list && rows.length > 0) {
        parts.push({ list, rows, hidden: [], images: look.images, unit })
      }
    }
    return { hidden, parts }
  }

  #drawn(number: number): DrawnPage {
    const page = this.#pages[number]!
    const { hidden, parts } = this.#over(number)
    const pad = 1
    const covered = hidden.map((line) => {
      const { x, y, width, height, depth } = this.#places(page)[line]!
      return {
        x: x / spPerPoint - pad,
        y: (y - height) / spPerPoint - pad,
        width: Math.max(width, 0) / spPerPoint + 2 * pad,
        height: Math.max(height + depth, 0) / spPerPoint + 2 * pad,
      }
    })
    const over = parts.map(({ list, rows, hidden, images }) => ({
      list: list.slice(),
      rows,
      hidden,
      images,
    }))
    const { look, list, version, links } = page
    return {
      page: number,
      version,
      ...sizeOf(list),
      links: links?.links ?? [],
      destinations: links?.destinations ?? [],
      pdf: look ? null : { page: number, covered },
      parts: look
        ? [
            { list: list.slice(), rows: null, hidden, images: look.images },
            ...over,
          ]
        : over,
    }
  }

  /** The pages that the viewer does not have as they are now. */
  #waiting({ first, last }: PageRange): { inView: number[]; others: number[] } {
    const { versions } = this.#sent
    const waiting = this.#pages.flatMap(({ version }, number) =>
      this.#isFull || versions.get(number) !== version ? [number] : []
    )
    const isInView = (page: number) => page >= first && page <= last
    return {
      inView: waiting.filter(isInView),
      others: waiting.filter((page) => !isInView(page)),
    }
  }

  /**
   * The next piece of what the viewer does not have, pages in view first. Null if
   * it has everything. `isSettled` if no more is to come after that.
   */
  async next(
    view: PageRange | undefined,
    isSettled: boolean
  ): Promise<DrawnPreview | null> {
    if (this.#pages.length === 0) return null
    const { inView, others } = this.#waiting(view ?? { first: 0, last: 2 })
    const chosen = new Set(inView.length > 0 ? inView : others.slice(0, batch))
    const isLast = chosen.size === inView.length + others.length
    if (chosen.size === 0 && (this.#sent.isComplete || !isSettled)) return null

    for (const number of chosen) await this.#prepareLook(this.#pages[number]!)
    const isFull = this.#isFull
    if (isFull) {
      this.#sent = {
        versions: new Map(),
        fonts: new Set(),
        images: new Set(),
        fromPdf: new Set(),
        pdf: -1,
        pdfHash: "",
        isComplete: false,
      }
      this.#isFull = false
    }
    const sent = this.#sent
    const needsPdf = [...chosen].some((page) => !this.#pages[page]!.look)
    let pdf: Uint8Array<ArrayBuffer> | null = null
    if (needsPdf && this.#pdf && sent.pdf !== this.#pdf.version) {
      pdf = this.#files.read(this.#pdf.path)
      sent.pdf = this.#pdf.version
      sent.pdfHash = pdf ? hashOf(pdf) : ""
      // It also replaces what the viewer shows of the others.
      for (const page of others) {
        if (sent.fromPdf.has(page)) chosen.add(page)
      }
      for (const page of chosen) await this.#prepareLook(this.#pages[page]!)
    }

    const pages = [...chosen].map((page) => this.#drawn(page))
    const parts = pages.flatMap(({ parts }) => parts)
    const fonts = new Map<string, DrawnFont>()
    for (const { list } of parts) {
      for (const key of fontsOf(readDisplayList(list)).keys()) {
        if (!sent.fonts.has(key)) fonts.set(key, this.#fonts.get(key)!)
      }
    }
    const images = new Map<string, DrawnImage>()
    for (const { id } of parts.flatMap(({ images }) => images)) {
      if (sent.images.has(id) || images.has(id)) continue
      const data = this.#files.read(id.slice(0, id.lastIndexOf("#")))
      const type = this.#images.get(id)
      if (data && type) images.set(id, { id, type, data })
    }
    for (const key of fonts.keys()) sent.fonts.add(key)
    for (const id of images.keys()) sent.images.add(id)
    for (const { page, version, pdf } of pages) {
      sent.versions.set(page, version)
      if (pdf) sent.fromPdf.add(page)
      else sent.fromPdf.delete(page)
    }
    sent.isComplete = isLast && isSettled
    if (sent.isComplete) {
      for (const page of sent.versions.keys()) {
        if (page >= this.count) sent.versions.delete(page)
      }
    }
    return {
      kind: "drawn-pages",
      full: isFull,
      complete: sent.isComplete,
      incomplete: false,
      pageCount: this.count,
      fonts: [...fonts.values()].map((font) => ({
        ...font,
        data: font.data.slice(),
      })),
      images: [...images.values()],
      ...(pdf && { pdf }),
      pages,
    }
  }

  /** For an edit whose result has to wait. The viewer keeps what it has. */
  nothingNew(isComplete: boolean): DrawnPreview {
    this.#sent.isComplete = isComplete
    return {
      kind: "drawn-pages",
      full: false,
      complete: isComplete,
      incomplete: false,
      pageCount: this.count,
      fonts: [],
      images: [],
      pages: [],
    }
  }

  async #prepareLook(page: Page) {
    if (page.look === undefined) page.look = await this.#look(read(page.list))
  }

  /** What `Jumps` needs. `spans` are the pieces of the sources by number. */
  jumpSource(
    spans: ReadonlyMap<number, SourceUnit>,
    text: JumpSource["text"]
  ): JumpSource {
    const units = new Map<number, SourceUnit>()
    /** rtex numbers the pieces of the source in one way, and lines in another. */
    const numbers = new Map<number, number>()
    const same = new Map<number, number>()
    for (const [unit, fragments] of this.#placements) {
      const span = spans.get(unit)
      if (!span) continue
      for (const page of new Set(fragments.map(({ page }) => page - 1))) {
        for (const line of this.#linesOf(unit, page)) {
          const { unit: number } = this.#places(this.#pages[page]!)[line]!
          if (number === null || same.has(number)) continue
          const first = numbers.get(unit) ?? number
          units.set(first, span)
          numbers.set(unit, first)
          same.set(number, first)
        }
      }
    }
    const numberOf = (unit: number) => {
      const number = numbers.get(unit) ?? -1 - unit
      const span = spans.get(unit)
      if (span) units.set(number, span)
      return number
    }
    const pages = this.#pages.map(({ list }, number) => {
      const { hidden, parts } = this.#over(number)
      return {
        parts: [
          ...(read(list) ? [{ list, rows: null, hidden }] : []),
          ...parts.map(({ list, rows, hidden, unit }) => ({
            list,
            rows,
            hidden,
            unit: numberOf(unit),
          })),
        ],
      }
    })
    const texts = (key: string) => this.#fonts.get(key)?.text ?? {}
    return { units, same, text, pages, texts }
  }
}

const isNear = (a: number, b: number) => Math.abs(a - b) <= near
const hasImage = ({ items }: { items: DisplayList["other"] }) =>
  items.some(({ type }) => type === "image")

/** Null for a list that is too long or that nobody can read. */
function read(list: Uint8Array): DisplayList | null {
  try {
    return readDisplayList(list)
  } catch {
    return null
  }
}

/** The size of a page in points. It is there also if the list is too long. */
function sizeOf(list: Uint8Array): { width: number; height: number } {
  const view = new DataView(list.buffer, list.byteOffset, list.byteLength)
  // Each record has a tag and its length first.
  for (let at = 16; at + 5 <= list.length;) {
    const start = at + 5
    if (view.getUint8(at) === tags.meta && start + 24 <= list.length) {
      const width = view.getInt32(start + 16, true) / spPerPoint
      const height = view.getInt32(start + 20, true) / spPerPoint
      if (width > 0 && height > 0) return { width, height }
      break
    }
    at = start + view.getUint32(at + 1, true)
  }
  return { width: 595, height: 842 }
}

/** The same for two PDFs that only differ in when they were made. */
function hashOf(pdf: Uint8Array): string {
  // The date and the number that comes from it are in the last objects.
  const end = Math.max(0, pdf.length - 2 ** 18)
  const rest = new TextDecoder("latin1")
    .decode(pdf.subarray(end))
    .replace(/\(D:\d{14}[^)]{0,9}\)|<[0-9A-F]{32}>/g, "")
  return sha256(pdf.subarray(0, end)) + sha256(new TextEncoder().encode(rest))
}

function typeOf(data: Uint8Array | null): DrawnImage["type"] | null {
  const start = String.fromCharCode(...(data?.subarray(0, 1024) ?? []))
  if (start.startsWith("\x89PNG")) return "png"
  if (start.startsWith("\xff\xd8\xff")) return "jpeg"
  return start.includes("%PDF-") ? "pdf" : null
}

/** Rows where the unit now is, as far as the last layout can tell. */
function moved(fragments: Fragment[], places: Fragment[]): Fragment[] {
  const [from, to] = [fragments[0], places[0]]
  if (!from || !to || from.baselines.length === 0) return fragments
  if (to.baselines.length === 0) return fragments
  const down = to.baselines[0]! - from.baselines[0]!
  const right = to.xs[0]! - from.xs[0]!
  return fragments.map((fragment) => ({
    ...fragment,
    page: fragment.page - from.page + to.page,
    xs: fragment.xs.map((x) => x + right),
    baselines: fragment.baselines.map((y) => y + down),
  }))
}
