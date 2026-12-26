import type { DrawnFont, DrawnPage, Preview } from "@unitex/compiler-api"
import {
  type DisplayList,
  type GlyphTexts,
  identity,
  type Item,
  lineRows,
  type Matrix,
  readDisplayList,
  spPerPoint,
  textRows,
  type TextRow,
  transformed,
} from "@unitex/compiler-api/display-list"

import type { PageLink } from "../state/links.ts"
import type { Parts } from "../state/match.ts"
import type { PageList } from "../state/pages.ts"
import { joinWords, textLayer } from "./drawn-text.ts"
import { Images } from "./images.ts"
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

/** A line of text on the page. Without rows, only its place counts. */
interface PlacedLine {
  x: number
  y: number
  rows: TextRow[]
}

/** Where a line belongs between these. */
function placeFor({ x, y }: PlacedLine, lines: readonly PlacedLine[]): number {
  let [place, least] = [lines.length, Infinity]
  for (const [i, line] of lines.entries()) {
    const distance = Math.hypot(line.x - x, line.y - y)
    if (distance > least) continue
    least = distance
    place = line.y > y ? i : i + 1
  }
  return place
}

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
  private lacksFont = false
  private readonly images = new Images(() => this.pdfReader())
  private reader: Promise<PdfReader> | null = null
  /** The bytes until something needs them. */
  private pdf: Uint8Array | Promise<PdfDocument> | null = null
  /** Lets the browser do something else between two drawings. */
  private pause = Promise.resolve()

  override get incomplete(): boolean {
    return super.incomplete || this.lacksFont
  }

  override async apply(preview: Preview, reader: Reader) {
    if (preview.kind !== this.kind) throw new Error("Another kind of preview")
    const added = await loadFonts(preview.fonts)
    const before = this.fonts
    this.fonts = new Map([...(preview.full ? [] : before), ...added.fonts])
    this.lacksFont = added.lacks || (this.lacksFont && !preview.full)
    const used = new Set(this.fonts.values())
    for (const font of before.values()) {
      if (!used.has(font)) document.fonts.delete(font.face)
    }
    return super.apply(preview, reader)
  }

  protected received(preview: Preview): void {
    if (preview.kind !== "drawn-pages") return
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

    const lists = known.parts.map(({ list }) => readDisplayList(list))
    const pictures = await Promise.all(
      known.parts.map((part, i) =>
        this.picturesOf(part, lists[i]!, request.scale)
      )
    )
    const canvas = await this.background(known, request, isOld)
    if (!canvas) return null
    if (isOld()) {
      // At once, and not when the browser gets to it.
      canvas.width = 0
      return null
    }

    const { scale, area } = request
    const context = canvas.getContext("2d")!
    const base: Matrix = [
      scale / spPerPoint,
      0,
      0,
      scale / spPerPoint,
      -(area?.x ?? 0) * scale,
      -(area?.y ?? 0) * scale,
    ]
    for (const [i, { rows, hidden }] of known.parts.entries()) {
      const list = lists[i]!
      const painter = new Painter(context, base, list, {
        font: (key) => this.fonts.get(key),
        image: (index) => pictures[i]!.get(index),
      })
      if (!rows) painter.page(new Set(hidden))
      for (const { line, x, y } of rows ?? []) {
        if (list.lines[line]) painter.line(list.lines[line], x, y)
      }
    }
    this.images.makeRoom()
    this.pause = nextTask()
    return {
      ...frame,
      element: canvas,
      scale,
      overlay: area ? undefined : this.overlay(known, lists),
    }
  }

  /** The pictures in a list, by their number there. */
  private async picturesOf(
    { images }: DrawnPage["parts"][number],
    list: DisplayList,
    scale: number
  ) {
    const sizes = imageSizes(list)
    const found = await Promise.all(
      images.map(async ({ index, id, page }) => {
        const size = sizes.get(index)
        if (!size) return []
        const [width, height] = size.map((side) => (side * scale) / spPerPoint)
        const picture = await this.images.get(id, page, width!, height!)
        return picture ? [[index, picture] as const] : []
      })
    )
    return new Map(found.flat())
  }

  /** White, or a page of the PDF without what is out of date in it. */
  private async background(
    { pdf }: DrawnPage,
    request: DrawRequest,
    isOld: () => boolean
  ): Promise<HTMLCanvasElement | null> {
    if (pdf) return this.pdfBackground(pdf, request, isOld)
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
    request: DrawRequest,
    isOld: () => boolean
  ): Promise<HTMLCanvasElement | null> {
    const { drawPdfPage } = await import("./pdf-document.ts")
    const source = this.pdf
    let canvas: HTMLCanvasElement | null
    try {
      const proxy = (await this.openPdf())?.pages[page]
      if (isOld()) return null
      if (!proxy) throw new Error("The PDF does not have this page")
      canvas = await drawPdfPage(proxy, request)
    } catch (error) {
      // A newer PDF has replaced it. It has the same page.
      if (source !== this.pdf || isOld()) return null
      throw error
    }
    if (!canvas) return null

    const { scale, area } = request
    const context = canvas.getContext("2d")!
    for (const { x, y, width, height } of covered) {
      const left = Math.floor((x - (area?.x ?? 0)) * scale)
      const top = Math.floor((y - (area?.y ?? 0)) * scale)
      const [w, h] = [
        Math.ceil(width * scale) + 1,
        Math.ceil(height * scale) + 1,
      ]
      // Beside it is the colour of the paper, or of a box around the text.
      const [r, g, b] = context.getImageData(
        left - 2,
        top + (h >> 1),
        1,
        1
      ).data
      const isOutside = left < 2 || top + h / 2 < 0 || left > canvas.width
      context.fillStyle = isOutside ? "white" : `rgb(${r} ${g} ${b})`
      context.fillRect(left, top, w, h)
    }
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
    lists: readonly DisplayList[]
  ): Promise<Overlay> {
    // The page is on the screen first.
    await nextTask()
    const text = textLayer(this.rowsOf(page, lists))
    if (!page.pdf) return { links: page.links, text }
    const { pdfOverlay } = await import("./pdf-document.ts")
    const proxy = (await this.openPdf())?.pages[page.pdf.page]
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
    const lines: PlacedLine[] = []
    const live: PlacedLine[][] = []
    for (const [i, { rows: placed, hidden }] of parts.entries()) {
      const list = lists[i]!
      if (placed) {
        const isAlone = parts.length === 1
        const part: PlacedLine[] = isAlone ? lines : []
        for (const { line: number, x, y } of placed) {
          const line = list.lines[number]
          if (!line) continue
          const move = { dx: x - line.x, dy: y - line.baseline }
          part.push({ x, y, rows: lineRows(list, line, texts, move) })
        }
        if (!isAlone) live.push(part)
        continue
      }
      around.push(...textRows(list, list.other, texts))
      const without = new Set(hidden)
      for (const [number, line] of list.lines.entries()) {
        const rows = without.has(number) ? [] : lineRows(list, line, texts)
        lines.push({ x: line.x, y: line.baseline, rows })
      }
    }
    // Places come from TeX's order, which knows columns. A live line belongs
    // beside the line that was closest to its place, also if that is hidden.
    for (const line of live.flat()) lines.splice(placeFor(line, lines), 0, line)
    const rows = lines.flatMap((line) => line.rows)
    const first = rows[0]?.y ?? 0
    return [
      ...around.filter(({ y }) => y <= first),
      ...rows,
      ...around.filter(({ y }) => y > first),
    ]
  }

  copied(text: string): string {
    return joinWords(text)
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
      const lists = drawn.parts.map(({ list }) => readDisplayList(list))
      lines = this.rowsOf(drawn, lists).map(({ words }) =>
        words.map(({ text }) => text).join(" ")
      )
    } catch {
      // As above.
    }
    return [new Set(lines), namesOf(page)]
  }

  dispose(): void {
    for (const { face } of this.fonts.values()) document.fonts.delete(face)
    this.fonts = new Map()
    this.images.clear()
    this.closePdf()
    void this.reader?.then((reader) => reader.dispose())
  }
}

async function loadFonts(fonts: readonly DrawnFont[]) {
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

/** The largest size of each image, in the list's unit. */
function imageSizes(list: DisplayList): Map<number, [number, number]> {
  const sizes = new Map<number, [number, number]>()
  const walk = (items: readonly Item[]) => {
    const saved: Matrix[] = []
    let matrix = identity
    for (const item of items) {
      if (item.type === "save") saved.push(matrix)
      else if (item.type === "restore") matrix = saved.pop() ?? identity
      else if (item.type === "matrix") matrix = transformed(matrix, item)
      else if (item.type === "image") {
        const before = sizes.get(item.index)
        const [a, b, c, d] = matrix
        const width = item.width * Math.hypot(a, b)
        if (before && before[0] >= width) continue
        sizes.set(item.index, [width, item.height * Math.hypot(c, d)])
      }
    }
  }
  walk(list.other)
  for (const { items } of list.lines) walk(items)
  return sizes
}
