import type {
  DrawnFont,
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
import { sha256 } from "./sha256.ts"
import { TexliveError } from "./texlive.ts"
import type { PageEvent } from "./types.ts"

type DrawnPreview = Extract<Preview, { kind: "drawn-pages" }>

/** Where the pages find the files that their lists name. */
export interface PageFiles {
  read(path: string): Uint8Array<ArrayBuffer> | null
  /** The path of a file of TeX Live, by its name alone. */
  search(name: string): string | null
}

export interface Page {
  readonly list: Uint8Array<ArrayBuffer>
  readonly links: DrawnPage["links"]
  readonly destinations: DrawnPage["destinations"]
  /** The lines that TeX read for it, by the path in the engine. */
  lines: ReadonlyMap<string, LineRange>
  /** Whether the list shows everything. Otherwise the page is from the PDF. */
  isDrawn: boolean | undefined
  /** Goes up whenever the page looks different. */
  version: number
}

/** Pages that go out together when they are not in view. */
export const batch = 20
const mapFile = "/texmf-dist/fonts/map/pdftex/updmap/pdftex.map"

/** The pages of a document, and what the viewer has of them. */
export class Pages {
  readonly #files: PageFiles
  #prepare!: ReturnType<typeof fontPreparer>
  #fonts = new Map<string, DrawnFont>()
  readonly #pages: Page[] = []
  /** Pages that the present run has reached. */
  #reached = 0
  /** Of the last run that ended. Pages that need it wait for the next one. */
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
    this.forgetFonts()
  }

  #nothing() {
    return {
      versions: new Map<number, number>(),
      fonts: new Set<string>(),
      /** Pages that it shows from the PDF. */
      fromPdf: new Set<number>(),
      pdfHash: "",
      isComplete: false,
      count: -1,
    }
  }

  /** Whether any page is only in the PDF. */
  get needsPdf() {
    return this.#pages.some(({ isDrawn }) => isDrawn === false)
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
    for (const page of this.#pages) page.isDrawn = undefined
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
      isDrawn: undefined,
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
    for (const page of this.#pages) await this.#look(page)
    if (this.#pages.every(({ isDrawn }) => isDrawn)) {
      this.#pdf = null
      return
    }
    if (isDraft) return
    const data = pdf()
    const hash = data ? await hashOf(data) : ""
    if (hash === this.#pdf?.hash) return
    this.#pdf = data && { data, hash }
    // It replaces the one that shows the others.
    for (const page of this.#pages)
      if (!page.isDrawn) page.version = ++this.#lastVersion
  }

  async #look(page: Page) {
    page.isDrawn ??= await this.#canDraw(read(page.list))
  }

  async #canDraw(list: DisplayList | null): Promise<boolean> {
    if (!list || !isDrawable(list)) return false
    // The engine says that there is an image, but not which one.
    if (list.other.some(({ type }) => type === "image")) return false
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
    // During a run, pages after this one can still change.
    const end = this.#isRunning && !this.#kept ? this.#reached : this.count
    for (let i = 0; i < end; i++) {
      if (!this.#isWaiting(i)) continue
      await this.#look(this.#pages[i]!)
      if (this.#isRunning && !this.#pages[i]!.isDrawn) {
        // The list gives neither a picture identity nor safe boxes for
        // arbitrary drawings. Keep the viewer's previous PDF page intact.
        if (i >= first && i <= last && this.#sent.fromPdf.has(i))
          this.#pendingPdf = true
        continue
      }
      numbers.push(i)
    }
    const inView = numbers.filter((page) => page >= first && page <= last)
    const others = numbers.filter((page) => page < first || page > last)
    const chosen = new Set(inView.length > 0 ? inView : others.slice(0, batch))
    const isAll = isLast && chosen.size === numbers.length
    if (chosen.size === 0 && (!isLast || this.#hasAll)) return null

    if (this.#isFull) this.#sent = this.#nothing()
    const full = this.#isFull
    this.#isFull = false
    const sent = this.#sent
    let pdf: Uint8Array<ArrayBuffer> | undefined
    const needsPdf = [...chosen].some((page) => !this.#pages[page]!.isDrawn)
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
    for (const { page, version, pdf } of pages) {
      sent.versions.set(page, version)
      if (pdf) sent.fromPdf.add(page)
      else sent.fromPdf.delete(page)
    }
    return {
      ...this.#preview(isAll),
      full,
      incomplete:
        this.#pendingPdf ||
        pages.some(({ pdf, parts }) => !pdf && parts.length === 0),
      fonts: [...fonts.values()].map((font) => ({
        ...font,
        data: font.data.slice(),
      })),
      ...(pdf && { pdf }),
      pages,
    }
  }

  get #hasAll() {
    return (
      this.#sent.isComplete && !this.#isFull && this.#sent.count === this.count
    )
  }

  /** For an edit that changes nothing in view, or nothing at all. */
  nothingNew(isComplete: boolean): DrawnPreview {
    const full = this.#isFull
    if (full) this.#sent = this.#nothing()
    this.#isFull = false
    return { ...this.#preview(isComplete), full }
  }

  #preview(isComplete: boolean): DrawnPreview {
    const sent = this.#sent
    sent.isComplete = isComplete
    sent.count = this.count
    if (isComplete) {
      for (const page of sent.versions.keys())
        if (page >= this.count) sent.versions.delete(page)
    }
    return {
      kind: "drawn-pages",
      full: false,
      complete: isComplete,
      incomplete: this.#pendingPdf,
      pageCount: this.count,
      fonts: [],
      images: [],
      pages: [],
    }
  }

  #drawn(number: number): DrawnPage {
    const { list, version, isDrawn, links, destinations } = this.#pages[number]!
    const isInPdf = !isDrawn && this.#pdf !== null
    return {
      page: number,
      version,
      ...sizeOf(list),
      links: [...links],
      destinations: [...destinations],
      pdf: isInPdf ? { page: number, covered: [] } : null,
      parts: isDrawn
        ? [{ list: list.slice(), rows: null, hidden: [], images: [] }]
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

/** Two runs of a session give the same bytes, because they have the same time. */
async function hashOf(data: Uint8Array<ArrayBuffer>): Promise<string> {
  // Only pages that a browser trusts have the fast one.
  if (!globalThis.crypto?.subtle) return sha256(data)
  const hash = await crypto.subtle.digest("SHA-256", data)
  return new Uint8Array(hash).join(" ")
}
