import type {
  DrawnFont,
  DrawnPage,
  DrawnPart,
  PageBox,
  Preview,
} from "@unitex/compiler-api"
import {
  type DisplayList,
  type GlyphTexts,
  lineRows,
  type Matrix,
  readDisplayList,
  spPerPoint,
  textRows,
  type TextRow,
} from "@unitex/compiler-api/display-list"

import type { PageLink } from "../state/links.ts"
import type { Parts } from "../state/match.ts"
import type { PageText } from "../state/page-text.ts"
import type { PageList } from "../state/pages.ts"
import { textLayer } from "./drawn-text.ts"
import { placedLines } from "./drawn-lines.ts"
import { type ImageUse, imageUses } from "./image-uses.ts"
import { Images, type Picture } from "./images.ts"
import { type Known, namesOf, PagesSource } from "./pages-source.ts"
import { Painter } from "./painter.ts"
import type { PdfDocument, PdfReader } from "./pdf-document.ts"
import type { Drawing, DrawRequest, Overlay, Reader } from "./source.ts"

interface LoadedFont {
  family: string
  face: FontFace
  glyphs: number
  text: Readonly<Record<string, string>>
}
type Fonts = ReadonlyMap<string, LoadedFont>
interface AddedFonts {
  fonts: (readonly [string, LoadedFont])[]
  /** The browser refused some. */
  lacks: boolean
}

const noFonts: AddedFonts = { fonts: [], lacks: false }

/** A line of text on the page. Without rows, only its place counts. */
interface TextLine {
  x: number
  y: number
  rows: TextRow[]
}

/** Where a line belongs between these. */
function placeFor({ x, y }: TextLine, lines: readonly TextLine[]): number {
  let [place, least] = [lines.length, Infinity]
  for (const [i, line] of lines.entries()) {
    const distance = Math.hypot(line.x - x, line.y - y)
    if (distance > least) continue
    least = distance
    place = line.y > y ? i : i + 1
  }
  return place
}

/** In bytes. A page has its own list, and one for each paragraph typed in. */
const maxLists = 4 * 1024 * 1024

let families = 0
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve))

/** Pages made of glyphs, which this draws itself, and of parts of a PDF. */
export class DrawnSource extends PagesSource {
  readonly kind = "drawn-pages"
  override readonly drawsParts = true
  override readonly hasText = true
  // Drawing happens in the page's own thread.
  readonly parallel = 1

  private fonts: Fonts = new Map()
  /** Those of the preview that comes next. */
  private added = noFonts
  private lacksFont = false
  /** The pages that lack a picture, and the names of what they looked like. */
  private readonly lacksPicture = new Map<number, string>()
  private readonly images = new Images(() => this.pdfReader())
  private reader: Promise<PdfReader> | null = null
  /** The bytes until something needs them. */
  private pdf: Uint8Array | Promise<PdfDocument> | null = null
  /** Lets the browser do something else between two drawings. */
  private pause = Promise.resolve()

  override get incomplete(): boolean {
    const isShown = ([page, key]: [number, string]) =>
      this.pages[page]?.key === key
    return (
      super.incomplete || this.lacksFont || [...this.lacksPicture].some(isShown)
    )
  }

  override async apply(preview: Preview, reader: Reader) {
    if (preview.kind !== this.kind) throw new Error("Another kind of preview")
    this.added = await loadFonts(preview.fonts)
    const known = [...this.fonts, ...this.added.fonts]
    try {
      return await super.apply(preview, reader)
    } finally {
      this.added = noFonts
      // The old ones, or the new ones if the preview was refused.
      const used = new Set(this.fonts.values())
      for (const [, font] of known) {
        if (!used.has(font)) document.fonts.delete(font.face)
      }
    }
  }

  protected received(preview: Preview): void {
    if (preview.kind !== "drawn-pages") return
    const { fonts, lacks } = this.added
    this.fonts = new Map([...(preview.full ? [] : this.fonts), ...fonts])
    this.lacksFont = lacks || (this.lacksFont && !preview.full)
    if (preview.full) this.images.clear()
    for (const image of preview.images) this.images.add(image)
    if (preview.full || preview.pdf) this.closePdf()
    if (preview.pdf) this.pdf = preview.pdf
  }

  async draw(request: DrawRequest): Promise<Drawing | null> {
    await this.pause
    const known = this.list.pages[request.page] as DrawnPage | undefined
    if (!known || request.signal.aborted) return null
    const frame = this.frame(request.page)
    const isOld = () =>
      request.signal.aborted || this.pages[request.page]?.key !== frame.key

    const { scale, area } = request
    const base: Matrix = [
      scale / spPerPoint,
      0,
      0,
      scale / spPerPoint,
      -(area?.x ?? 0) * scale,
      -(area?.y ?? 0) * scale,
    ]
    const size = {
      width: area?.pixelWidth ?? request.pixelWidth,
      height: area?.pixelHeight ?? request.pixelHeight,
    }
    const lists = listsOf(known)
    const parts = await Promise.all(
      known.parts.map(async (part, i) => {
        const list = lists[i]!
        const lines = placedLines(part, list)
        const other = part.rows ? [] : list.other
        const uses = imageUses(other, lines, base, size)
        return { list, lines, pictures: await this.picturesOf(part, uses) }
      })
    )
    const pdf = known.pdf && this.openPdf()
    const canvas = await this.background(known, pdf, request, isOld)
    if (!canvas) return null
    // Closed, because another one with its name came meanwhile.
    const isClosed = parts.some(({ pictures }) =>
      [...pictures.values()].some((picture) => picture?.image.width === 0)
    )
    if (isOld() || isClosed) {
      // At once, and not when the browser gets to it.
      canvas.width = 0
      return null
    }

    const context = canvas.getContext("2d")!
    for (const [i, { list, lines, pictures }] of parts.entries()) {
      const painter = new Painter(context, base, list, {
        font: (key) => this.fonts.get(key),
        image: (index) => pictures.get(index) ?? undefined,
      })
      if (!known.parts[i]!.rows) painter.other()
      for (const line of lines) painter.line(line)
      const isWhole = [...pictures.values()].every((picture) => picture)
      if (!isWhole) this.lacksPicture.set(request.page, frame.key)
    }
    this.images.makeRoom()
    this.pause = nextTask()
    return {
      ...frame,
      element: canvas,
      scale,
      overlay: area ? undefined : this.overlay(known, lists, pdf),
    }
  }

  /** Null for a picture that the browser cannot show, or that nobody sent. */
  private async picturesOf(
    { images }: DrawnPart,
    uses: ReadonlyMap<number, ImageUse>
  ): Promise<Map<number, Picture | null>> {
    const names = new Map(images.map((image) => [image.index, image]))
    const found = await Promise.all(
      [...uses].map(async ([index, use]) => {
        const name = names.get(index)
        const picture = name && (await this.images.get(name.id, name.page, use))
        return [index, picture ?? null] as const
      })
    )
    return new Map(found)
  }

  /** White, or a page of the PDF without what is out of date in it. */
  private async background(
    { pdf: part }: DrawnPage,
    pdf: Promise<PdfDocument> | null,
    request: DrawRequest,
    isOld: () => boolean
  ): Promise<HTMLCanvasElement | null> {
    if (part) return this.pdfBackground(part, pdf, request, isOld)
    const { area, pixelWidth, pixelHeight } = request
    const canvas = document.createElement("canvas")
    canvas.width = area?.pixelWidth ?? pixelWidth
    canvas.height = area?.pixelHeight ?? pixelHeight
    const context = canvas.getContext("2d")!
    context.fillStyle = "white"
    context.fillRect(0, 0, canvas.width, canvas.height)
    return canvas
  }

  private async pdfBackground(
    { page, covered }: NonNullable<DrawnPage["pdf"]>,
    pdf: Promise<PdfDocument> | null,
    request: DrawRequest,
    isOld: () => boolean
  ): Promise<HTMLCanvasElement | null> {
    let canvas: HTMLCanvasElement | null
    try {
      const [{ drawPdfPage }, document] = await Promise.all([
        import("./pdf-document.ts"),
        pdf,
      ])
      const proxy = document?.pages[page]
      if (isOld()) return null
      if (!proxy) throw new Error("The PDF does not have this page")
      canvas = await drawPdfPage(proxy, request)
    } catch (error) {
      // A newer PDF has replaced it. It has the same page.
      if (pdf !== this.pdf || isOld()) return null
      throw error
    }
    if (!canvas) return null

    for (const box of covered) hide(canvas, box, request)
    return canvas
  }

  private openPdf(): Promise<PdfDocument> | null {
    if (this.pdf instanceof Uint8Array) {
      const data = this.pdf
      this.pdf = this.pdfReader().then((reader) => reader.open(data))
    }
    return this.pdf
  }

  private pdfReader(): Promise<PdfReader> {
    return (this.reader ??= import("./pdf-document.ts").then(
      ({ PdfReader }) => new PdfReader()
    ))
  }

  private closePdf(): void {
    if (this.pdf instanceof Promise) {
      void this.pdf.then(
        ({ proxy }) => proxy.loadingTask.destroy(),
        () => {}
      )
    }
    this.pdf = null
  }

  private async overlay(
    page: DrawnPage,
    lists: readonly DisplayList[],
    pdf: Promise<PdfDocument> | null
  ): Promise<Overlay> {
    // The page is on the screen first.
    await nextTask()
    const text = textLayer(this.rowsOf(page, lists))
    if (!page.pdf) return { links: page.links, text }
    const { pdfOverlay } = await import("./pdf-document.ts")
    // A newer PDF can have another page there, and the old one is closed.
    const document = pdf === this.pdf ? await pdf : null
    const proxy = document?.pages[page.pdf.page]
    if (!proxy) return { links: page.links, text }
    const old = await pdfOverlay(proxy)
    const isCovered = (x: number, y: number) =>
      page.pdf!.covered.some(
        (box) =>
          x >= box.x &&
          x <= box.x + box.width &&
          y >= box.y &&
          y <= box.y + box.height
      )
    // PDF.js gives places in percent.
    const place = (value: string, size: number) =>
      (Number.parseFloat(value) / 100) * size
    for (const element of old.text!.querySelectorAll<HTMLElement>("span")) {
      const { left, top } = element.style
      const [x, y] = [place(left, page.width), place(top, page.height)]
      if (isCovered(x + 1, y + 3)) element.remove()
    }
    old.text!.append(...text.childNodes)
    const links = old.links.filter(
      ({ box }) => !isCovered(box.x + box.width / 2, box.y + box.height / 2)
    )
    return { links: [...links, ...page.links], text: old.text }
  }

  /** The text of our own parts, in the order in which one reads it. */
  private rowsOf(
    { parts }: DrawnPage,
    lists: readonly DisplayList[]
  ): TextRow[] {
    const texts: GlyphTexts = (key) => this.fonts.get(key)?.text ?? {}
    const around: TextRow[] = []
    const lines: TextLine[] = []
    const live: TextLine[] = []
    for (const [i, part] of parts.entries()) {
      const list = lists[i]!
      if (part.rows) {
        for (const { line, dx, dy } of placedLines(part, list)) {
          const rows = lineRows(list, line, texts, { dx, dy })
          live.push({ x: line.x + dx, y: line.baseline + dy, rows })
        }
        continue
      }
      around.push(...textRows(list, list.other, texts))
      const without = new Set(part.hidden)
      for (const [number, line] of list.lines.entries()) {
        const rows = without.has(number) ? [] : lineRows(list, line, texts)
        lines.push({ x: line.x, y: line.baseline, rows })
      }
    }
    // Places come from TeX's order, which knows columns. A live line belongs
    // beside the line that was closest to its place, also if that is hidden.
    if (parts.length === 1) lines.push(...live)
    else for (const line of live) lines.splice(placeFor(line, lines), 0, line)
    const rows = lines.flatMap((line) => line.rows)
    const first = rows[0]?.y ?? 0
    return [
      ...around.filter(({ y }) => y <= first),
      ...rows,
      ...around.filter(({ y }) => y > first),
    ]
  }

  override async find(to: Exclude<PageLink["to"], { url: string }>) {
    const found = await super.find(to)
    if (found || !this.pdf) return found
    const document = await this.openPdf()
    const { findInPdf } = await import("./pdf-document.ts")
    return document && findInPdf(document, to)
  }

  protected partsOfDrawing(list: PageList, { page }: Reader): Parts[] {
    return this.partsOfPage(list.pages[page]!)
  }

  /** Its lines of text. A broken page has none here, and fails when drawn. */
  protected partsOfPage(page: Known): Parts[] {
    const drawn = page as DrawnPage
    let lines: string[] = []
    try {
      const lists = listsOf(drawn)
      lines = this.rowsOf(drawn, lists).map(({ words }) =>
        words.map(({ text }) => text).join(" ")
      )
    } catch {
      // As above.
    }
    return [new Set(lines), namesOf(page)]
  }

  /** Without what is only in the PDF behind a page. */
  async texts(): Promise<PageText[]> {
    return (this.list.pages as DrawnPage[]).flatMap((known, page) => {
      const rows = this.rowsOf(known, listsOf(known))
      return rows.flatMap(({ x, y, angle, size, words }) =>
        angle === 0
          ? words.map((word) => ({
              page,
              x: x + word.x,
              y: y - 0.8 * size,
              width: word.width,
              height: size,
              text: word.text,
            }))
          : []
      )
    })
  }

  dispose(): void {
    for (const { face } of this.fonts.values()) document.fonts.delete(face)
    this.fonts = new Map()
    this.images.clear()
    this.closePdf()
    void this.reader?.then((reader) => reader.dispose())
  }
}

async function loadFonts(fonts: readonly DrawnFont[]): Promise<AddedFonts> {
  let lacks = false
  const loaded = await Promise.all(
    fonts.map(async ({ key, data, glyphs, text }) => {
      const family = `unitex-glyphs-${++families}`
      try {
        const face = await new FontFace(family, data).load()
        document.fonts.add(face)
        return [[key, { family, face, glyphs, text }] as const]
      } catch {
        // The browser refuses fonts that are not well formed.
        lacks = true
        return []
      }
    })
  )
  return { fonts: loaded.flat(), lacks }
}

/** Reads the lists of a page, which together have a limit too. */
function listsOf({ parts }: DrawnPage): DisplayList[] {
  const size = parts.reduce((sum, { list }) => sum + list.length + 1000, 0)
  if (size > maxLists) throw new TypeError("The lists of a page are too long")
  return parts.map(({ list }) => readDisplayList(list))
}

/** Covers text that is out of date with the colour around it. */
function hide(
  canvas: HTMLCanvasElement,
  { x, y, width, height }: Omit<PageBox, "page">,
  { scale, area }: DrawRequest
): void {
  const left = Math.floor((x - (area?.x ?? 0)) * scale)
  const top = Math.floor((y - (area?.y ?? 0)) * scale)
  const right = left + Math.ceil(width * scale) + 1
  const bottom = top + Math.ceil(height * scale) + 1
  // The canvas can have only a part of the box.
  const [x1, y1] = [Math.max(left, 0), Math.max(top, 0)]
  const [x2, y2] = [
    Math.min(right, canvas.width),
    Math.min(bottom, canvas.height),
  ]
  if (x1 >= x2 || y1 >= y2) return
  // Beside it is the colour of the paper, or of a box around the text. If the
  // canvas has neither side, there is still more paper than ink between letters.
  const beside =
    left >= 2 ? left - 2 : right + 1 < canvas.width ? right + 1 : x1
  const context = canvas.getContext("2d")!
  context.fillStyle = commonest(
    context.getImageData(beside, y1, 1, y2 - y1).data
  )
  context.fillRect(x1, y1, x2 - x1, y2 - y1)
}

function commonest(pixels: Uint8ClampedArray): string {
  const counts = new Map<string, number>()
  for (let i = 0; i < pixels.length; i += 4) {
    const color = `rgb(${pixels[i]} ${pixels[i + 1]} ${pixels[i + 2]})`
    counts.set(color, (counts.get(color) ?? 0) + 1)
  }
  const [[color]] = [...counts].sort(([, a], [, b]) => b - a) as [
    [string, number],
  ]
  return color
}
