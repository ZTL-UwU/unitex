import type {
  DrawnFont,
  DrawnImage,
  DrawnPage,
  PageRange,
  Preview,
} from "@unitex/compiler-api"
import {
  type DisplayList,
  fontPreparer,
  fontsOf,
  isDrawable,
  readDisplayList,
  spPerPoint,
  tags,
} from "@unitex/compiler-api/display-list/driver"

import type { LineRange } from "./runner.ts"
import { Pictures } from "./pictures.ts"
import { hashOf } from "./sha256.ts"
import { TexliveError } from "./texlive.ts"
import type { PageEvent } from "./types.ts"

type DrawnPreview = Extract<Preview, { kind: "drawn-pages" }>

/** Where the pages find the files that their lists name. */
export interface PageFiles {
  read(path: string): Uint8Array<ArrayBuffer> | null
  /** The path of a file of TeX Live, by its name alone. */
  search(name: string): string | null
  /** An image that the present run read. Not a copy, so that it is known again. */
  image(path: string): Uint8Array<ArrayBuffer> | null
}

/** What a page needs besides its list. */
interface Look {
  /** Whether the list shows everything. Otherwise the page is from the PDF. */
  isDrawn: boolean
  images: { index: number; picture: DrawnImage; page: number }[]
  /** The files of the images as they were. A list only has their names. */
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer> | null>
}

export interface Page {
  readonly list: Uint8Array<ArrayBuffer>
  readonly links: DrawnPage["links"]
  readonly destinations: DrawnPage["destinations"]
  /** The lines that TeX read for it, by the path in the engine. */
  lines: ReadonlyMap<string, LineRange>
  look: Look | undefined
  /** Whether the last PDF shows it as it is now. */
  isInPdf: boolean
  /** Goes up whenever the page looks different. */
  version: number
}

/** Pages that go out together when they are not in view. */
export const batch = 20
/** A message with this much in new images takes no more pages. */
const imageBatch = 8 * 2 ** 20
/** The viewer may keep this much in images that no page shows any more. */
const maxUnused = 64 * 2 ** 20
const mapFile = "/texmf-dist/fonts/map/pdftex/updmap/pdftex.map"

/** The pages of a document, and what the viewer has of them. */
export class Pages {
  readonly #files: PageFiles
  readonly #pictures: Pictures
  #prepare!: ReturnType<typeof fontPreparer>
  #fonts = new Map<string, DrawnFont>()
  readonly #pages: Page[] = []
  /** Pages that the present run has reached. */
  #reached = 0
  /** Of the last run that made one. Pages that need a new one wait for it. */
  #pdf: { data: Uint8Array<ArrayBuffer>; hash: string } | null = null
  #isRunning = false
  #kept = false
  #pendingPdf = false
  #lastVersion = 0
  #sent = this.#nothing()
  /** The next preview has to be complete in itself. */
  #isFull = true

  constructor(files: PageFiles) {
    this.#files = files
    this.#pictures = new Pictures(files.image)
    this.forgetFonts()
  }

  #nothing() {
    return {
      versions: new Map<number, number>(),
      fonts: new Set<string>(),
      /** How large each one is. */
      images: new Map<string, number>(),
      /** Pages that it shows from the PDF. */
      fromPdf: new Set<number>(),
      /** Pages that it shows as they were before, or empty. */
      lacking: new Set<number>(),
      pdfHash: "",
      isComplete: false,
      count: -1,
    }
  }

  /** The viewer starts again. What there is no way to show stays so. */
  #forget() {
    const { lacking } = this.#sent
    this.#sent = this.#nothing()
    for (const page of lacking) this.#sent.lacking.add(page)
  }

  /** Whether any page is only in the PDF. */
  get needsPdf() {
    return this.#pages.some(({ look }) => look?.isDrawn === false)
  }
  /** Whether the viewer is at a page that only the PDF can show. */
  async waitsForPdf({ first, last }: PageRange) {
    for (let i = Math.max(first, 0); i <= last && i < this.count; i++) {
      await this.#look(i)
      if (!this.#pages[i]!.look!.isDrawn) return true
    }
    return false
  }
  get count() {
    return this.#pages.length
  }
  get reached() {
    return this.#reached
  }
  get all(): readonly Page[] {
    return this.#pages
  }

  /** A font of the project has changed. */
  forgetFonts() {
    const { read, search } = this.#files
    this.#fonts = new Map()
    this.#isFull = true
    this.#prepare = fontPreparer({
      map: async () =>
        new TextDecoder("latin1").decode(read(mapFile) ?? undefined),
      read: async (name) => {
        const path = name.includes("/") ? name : search(name)
        return path === null ? null : read(path)
      },
    })
    for (const page of this.#pages) {
      page.look = undefined
      page.isInPdf = false
    }
  }

  /** The next preview is for a viewer that has nothing. */
  startAgain() {
    this.#isFull = true
  }

  /** A run goes on after this many pages. */
  begin(count: number) {
    this.#reached = count
    this.#isRunning = true
    this.#kept = false
    this.#pendingPdf = false
  }

  /** Reattach a provisional suffix. The real execution stays at the join. */
  keep(
    suffix: readonly {
      event: PageEvent
      lines: ReadonlyMap<string, LineRange>
    }[]
  ) {
    const reached = this.#reached
    for (const { event, lines } of suffix)
      this.add({ ...event, number: this.#reached + 1 }, lines)
    this.#pages.length = this.#reached
    this.#reached = reached
    this.#kept = true
  }

  /** Takes a page that the run has just finished. */
  add(event: PageEvent, lines: ReadonlyMap<string, LineRange>) {
    const number = event.number - 1
    this.#reached = event.number
    const current = this.#pages[number]
    if (current && current.list === event.bytes) {
      current.lines = lines
      return
    }
    const next = {
      list: (event.bytes ?? new Uint8Array(0)) as Uint8Array<ArrayBuffer>,
      links: event.links.map(({ box, to }) => ({
        box: {
          ...box,
          width: Math.max(box.width, 0),
          height: Math.max(box.height, 0),
        },
        to,
      })),
      destinations: event.destinations.map((place) => ({ ...place })),
      lines: new Map(lines),
    }
    const old = this.#pages[number]
    if (old && isSame(old, next)) {
      old.lines = next.lines
      return
    }
    this.#pages[number] = {
      ...next,
      look: undefined,
      isInPdf: false,
      version: ++this.#lastVersion,
    }
  }

  /**
   * The run ended. `keeps`: it did not get to the end of the document, so pages
   * after it may still be there. `pdf` is only asked for if a page needs it. A
   * draft has none, and another run follows.
   */
  async end(
    keeps: boolean,
    isDraft: boolean,
    pdf: () => Uint8Array<ArrayBuffer> | null
  ) {
    this.#isRunning = false
    this.#pendingPdf = false
    if (!keeps) this.#pages.length = Math.min(this.#pages.length, this.#reached)
    for (const number of this.#pages.keys()) await this.#look(number)
    if (!this.needsPdf) {
      this.#pdf = null
      return
    }
    const data = isDraft ? null : pdf()
    // After a fatal error, the last one is still right for pages that are the same.
    if (!data) return
    // Two runs of a session give the same bytes, because they have the same time.
    const hash = await hashOf(data)
    const isNew = hash !== this.#pdf?.hash
    if (isNew) this.#pdf = { data, hash }
    for (const [number, page] of this.#pages.entries()) {
      page.isInPdf = true
      // A new one replaces the one that shows the others. Without a new one, a
      // page may still be empty, from a run that had none.
      if (!page.look!.isDrawn && (isNew || !this.#sent.fromPdf.has(number)))
        page.version = ++this.#lastVersion
    }
  }

  /** Makes sure that the page has a look, and that it is from the present files. */
  async #look(number: number) {
    const page = this.#pages[number]!
    const old = page.look
    // A page that the run has not reached is still one with the old files.
    if (old && (number >= this.#reached || this.#hasSameFiles(old))) return
    const look = (page.look = await this.#findLook(read(page.list)))
    if (!old) return
    page.isInPdf = false
    const isSame = look.images.every(
      ({ picture }, i) => picture.id === old.images[i]?.picture.id
    )
    if (!isSame || old.isDrawn !== look.isDrawn)
      page.version = ++this.#lastVersion
  }

  #hasSameFiles({ files }: Look) {
    for (const [file, data] of files)
      if (this.#pictures.read(file) !== data) return false
    return true
  }

  async #findLook(list: DisplayList | null): Promise<Look> {
    const images: Look["images"] = []
    const files = new Map<string, Uint8Array<ArrayBuffer> | null>()
    if (!list || !isDrawable(list) || !(await this.#hasFonts(list)))
      return { isDrawn: false, images, files }
    let isDrawn = true
    for (const [index, { file, page }] of list.images) {
      const data = this.#pictures.read(file)
      files.set(file, data)
      const picture = data && (await this.#pictures.of(data))
      if (picture) images.push({ index, picture, page: Math.max(page, 1) })
      else isDrawn = false
    }
    return { isDrawn, images, files }
  }

  async #hasFonts(list: DisplayList): Promise<boolean> {
    for (const [key, font] of fontsOf(list)) {
      if (this.#fonts.has(key)) continue
      try {
        const prepared = await this.#prepare(font)
        if (!prepared) return false
        this.#fonts.set(key, { key, ...prepared })
      } catch (error) {
        // Without a connection for fonts, the PDF still shows the page.
        if (error instanceof TexliveError) return false
        throw error
      }
    }
    return true
  }

  /** Whether the viewer lacks a page that it could get now. */
  #isWaiting(number: number): boolean {
    const page = this.#pages[number]!
    return this.#isFull || this.#sent.versions.get(number) !== page.version
  }

  /** How many pages the run has finished that the viewer does not have. */
  get waiting() {
    let count = 0
    for (let i = 0; i < this.#reached; i++) if (this.#isWaiting(i)) count++
    return count
  }

  /**
   * The next piece of what the viewer does not have, pages in view first. Null if
   * there is nothing for now. `isLast`: the document is settled, so when this has
   * sent everything, it is complete.
   */
  async next(
    { first, last }: PageRange,
    isLast: boolean
  ): Promise<DrawnPreview | null> {
    const numbers: number[] = []
    if (isLast && this.#unused > maxUnused) this.#isFull = true
    // During a run, pages after this one can still change.
    const end = this.#isRunning && !this.#kept ? this.#reached : this.count
    for (let i = 0; i < end; i++) {
      await this.#look(i)
      const { look, isInPdf } = this.#pages[i]!
      const hasOld = !this.#isFull && this.#sent.versions.has(i)
      if (this.#isRunning) {
        if (!this.#isWaiting(i)) continue
        if (!look!.isDrawn) {
          // The list has something that nobody can draw, and the new PDF is not
          // there yet. The viewer keeps the page that it has.
          if (i >= first && i <= last && hasOld) this.#pendingPdf = true
          continue
        }
      } else if (look!.isDrawn || isInPdf) this.#sent.lacking.delete(i)
      else {
        // There will be no new PDF. An old page says more than an empty one.
        this.#sent.lacking.add(i)
        if (hasOld) continue
      }
      if (!this.#isWaiting(i)) continue
      numbers.push(i)
    }
    const inView = numbers.filter((page) => page >= first && page <= last)
    const others = numbers.filter((page) => page < first || page > last)
    const chosen = this.#choose(inView.length > 0 ? inView : others)
    const isAll = isLast && chosen.size === numbers.length
    if (chosen.size === 0 && (!isLast || this.#hasAll)) return null

    if (this.#isFull) this.#forget()
    const full = this.#isFull
    this.#isFull = false
    const sent = this.#sent
    let pdf: Uint8Array<ArrayBuffer> | undefined
    const needsPdf = [...chosen].some(
      (page) => !this.#pages[page]!.look!.isDrawn
    )
    if (needsPdf && this.#pdf && sent.pdfHash !== this.#pdf.hash) {
      sent.pdfHash = this.#pdf.hash
      pdf = this.#pdf.data.slice()
      for (const page of others) if (sent.fromPdf.has(page)) chosen.add(page)
    }

    const pages = [...chosen].map((page) => this.#drawn(page))
    const fonts = new Map<string, DrawnFont>()
    for (const { list } of pages.flatMap(({ parts }) => parts)) {
      for (const key of fontsOf(readDisplayList(list)).keys())
        if (!sent.fonts.has(key)) fonts.set(key, this.#fonts.get(key)!)
    }
    for (const key of fonts.keys()) sent.fonts.add(key)
    const images = this.#newImages([...chosen])
    for (const { id, data } of images) sent.images.set(id, data.length)
    for (const { page, version, pdf } of pages) {
      sent.versions.set(page, version)
      if (pdf) sent.fromPdf.add(page)
      else sent.fromPdf.delete(page)
      if (pdf || this.#pages[page]!.look!.isDrawn) sent.lacking.delete(page)
    }
    return {
      ...this.#preview(isAll),
      full,
      fonts: [...fonts.values()].map((font) => ({
        ...font,
        data: font.data.slice(),
      })),
      images,
      ...(pdf && { pdf }),
      pages,
    }
  }

  /** Not all of them, if they would make the message too long. */
  #choose(numbers: number[]): Set<number> {
    const chosen: number[] = []
    let size = 0
    for (const number of numbers) {
      chosen.push(number)
      for (const { data } of this.#newImages([number])) size += data.length
      if (chosen.length === batch || size > imageBatch) break
    }
    return new Set(chosen)
  }

  /** The images of these pages that the viewer does not have. */
  #newImages(numbers: readonly number[]): DrawnImage[] {
    const found = new Map<string, DrawnImage>()
    for (const number of numbers) {
      const { isDrawn, images } = this.#pages[number]!.look!
      if (!isDrawn) continue
      for (const { picture } of images)
        if (this.#isFull || !this.#sent.images.has(picture.id))
          found.set(picture.id, picture)
    }
    return [...found.values()]
  }

  /** The bytes of images that the viewer has and no page shows. */
  get #unused() {
    const used = new Set(
      this.#pages.flatMap(({ look }) =>
        (look?.images ?? []).map(({ picture }) => picture.id)
      )
    )
    let size = 0
    for (const [id, length] of this.#sent.images)
      if (!used.has(id)) size += length
    return size
  }

  get #hasAll() {
    return (
      this.#sent.isComplete && !this.#isFull && this.#sent.count === this.count
    )
  }

  /** For an edit that changes nothing in view, or nothing at all. */
  nothingNew(isComplete: boolean): DrawnPreview {
    const full = this.#isFull
    if (full) this.#forget()
    this.#isFull = false
    return { ...this.#preview(isComplete), full }
  }

  #preview(isComplete: boolean): DrawnPreview {
    const sent = this.#sent
    sent.isComplete = isComplete
    sent.count = this.count
    if (isComplete) {
      for (const pages of [sent.versions, sent.lacking])
        for (const page of pages.keys())
          if (page >= this.count) pages.delete(page)
    }
    return {
      kind: "drawn-pages",
      full: false,
      complete: isComplete,
      incomplete: this.#pendingPdf || sent.lacking.size > 0,
      pageCount: this.count,
      fonts: [],
      images: [],
      pages: [],
    }
  }

  #drawn(number: number): DrawnPage {
    const page = this.#pages[number]!
    const { list, version, links, destinations } = page
    const { isDrawn, images } = page.look!
    const isInPdf = !isDrawn && page.isInPdf
    return {
      page: number,
      version,
      ...sizeOf(list),
      links: [...links],
      destinations: [...destinations],
      pdf: isInPdf ? { page: number, covered: [] } : null,
      parts: isDrawn
        ? [
            {
              list: list.slice(),
              rows: null,
              hidden: [],
              images: images.map(({ index, picture, page }) => ({
                index,
                id: picture.id,
                page,
              })),
            },
          ]
        : [],
    }
  }

  /** What glyphs mean, by the key of their font. */
  texts = (key: string) => this.#fonts.get(key)?.text ?? {}
}

const isSame = (
  a: Page,
  b: Pick<Page, "list" | "links" | "destinations">
): boolean =>
  a.list.length === b.list.length &&
  a.list.every((byte, i) => byte === b.list[i]) &&
  JSON.stringify([a.links, a.destinations]) ===
    JSON.stringify([b.links, b.destinations])

/** Null for a list that is too long or that nobody can read. */
export function read(list: Uint8Array): DisplayList | null {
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
