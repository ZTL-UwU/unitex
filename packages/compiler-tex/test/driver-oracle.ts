// Compares what a session has shown with runs from the first line, each in an
// engine of its own, without checkpoints, reuse or draft mode.
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { CompileEvent } from "@unitex/compiler-api"
import {
  fontKey,
  glyphOf,
  readDisplayList,
} from "@unitex/compiler-api/display-list"

import { readLog } from "../src/diagnostics.ts"
import { Engine, type EngineParts, folder, NotLines } from "../src/engine.ts"
import type { References } from "../src/references.ts"
import type { PageEvent, SourceVersion } from "../src/types.ts"
import type { DrawnPages } from "./setup.ts"

export type Files = Map<string, string | Uint8Array<ArrayBuffer>>
type Drawn = DrawnPages["pages"][number]

const isSame = (
  a: Uint8Array | null | undefined,
  b: Uint8Array | null | undefined
) => (a && b ? Buffer.compare(a, b) === 0 : !a && !b)

const bytesOf = (content: string | Uint8Array) =>
  typeof content === "string" ? new TextEncoder().encode(content) : content

export interface Clean {
  errors: string[]
  runs: number
  isSettled: boolean
  pages: PageEvent[]
  pdf: Uint8Array | null
  /** The folder of the main file, from which the document names its images. */
  home: string
  /** The project's files, by their path. */
  files: ReadonlyMap<string, Uint8Array>
}

/** Runs the document until nothing changes that it writes. */
export async function runClean(
  parts: Omit<EngineParts, "onTick" | "scratch">,
  references: References,
  files: Files,
  main: string,
  time: number
): Promise<Clean> {
  const name = main.slice(main.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "")
  const project = new Map(
    Array.from(files, ([path, content]) => [path, bytesOf(content)])
  )
  const made = new Map<string, Uint8Array>()
  const notLines = new Set<string>()
  const inputs = () => {
    const all = new Map<string, SourceVersion>()
    for (const [path, bytes] of [...project, ...made]) {
      const isLines =
        /\.(?:tex|ltx|tikz|pgf)$/i.test(path) &&
        typeof files.get(path) === "string" &&
        !made.has(path) &&
        !notLines.has(path)
      all.set(
        path,
        isLines
          ? parts.bindings.source(bytes)
          : { byteInput: true, bytes, starts: [] }
      )
    }
    return all
  }
  for (let runs = 1; ; runs++) {
    let engine: Engine
    let pages: PageEvent[]
    for (;;) {
      pages = []
      engine = new Engine(
        { ...parts, scratch: { file: undefined, room: 0 }, onTick: () => {} },
        { main, name, time },
        inputs()
      )
      engine.begin(600_000, () => false)
      try {
        for (;;) {
          const step = engine.step(1e9, { save: false, savePage: false })
          pages.push(...step.pages)
          if (step.result.reason === "end") break
        }
        break
      } catch (error) {
        engine.dispose()
        if (!(error instanceof NotLines) || notLines.has(error.path))
          throw error
        notLines.add(error.path)
      }
    }
    const { files: written } = engine.written()
    const log = engine.readFile(`${folder}${engine.home}${name}.log`)
    const result = await references.update(
      {
        main,
        name,
        project,
        written,
        log: new TextDecoder().decode(log ?? undefined),
      },
      () => false
    )
    let isSettled = true
    for (const [path, data] of [...written, ...result.made]) {
      if (data === null) {
        if (made.delete(path)) isSettled = false
      } else if (!isSame(made.get(path) ?? project.get(path), data)) {
        made.set(path, data)
        isSettled = false
      }
    }
    const pdf = engine.pdf()
    engine.dispose()
    if (isSettled || runs === 8) {
      const errors = readLog(
        new TextDecoder().decode(log ?? undefined),
        project.keys(),
        engine.home
      )
        .filter((item) => item.severity === "error")
        .map((item) => item.message)
      const { home } = engine
      return { runs, isSettled, pages, pdf, errors, home, files: project }
    }
  }
}

/** The pages as the viewer has them after all previews. */
export class Viewer {
  readonly pages = new Map<number, Drawn>()
  readonly fonts = new Map<string, DrawnPages["fonts"][number]>()
  readonly images = new Map<string, DrawnPages["images"][number]>()
  /** How many images came, also those that came again. */
  imagesTaken = 0
  pdf: Uint8Array | null = null
  count = 0
  /** What the last preview says. */
  isIncomplete = false
  errors: string[] = []
  end = ""

  take(event: CompileEvent) {
    if (event.type === "diagnostics")
      this.errors = event.items
        .filter(({ severity }) => severity === "error")
        .map(({ message }) => message)
    if (event.type === "done" || event.type === "cancelled")
      this.end = event.type
    if (event.type !== "preview" || event.output.kind !== "drawn-pages") return
    const { output } = event
    if (output.full) {
      this.pages.clear()
      this.fonts.clear()
      this.images.clear()
    }
    for (const font of output.fonts) this.fonts.set(font.key, font)
    for (const image of output.images) this.images.set(image.id, image)
    this.imagesTaken += output.images.length
    if (output.pdf) this.pdf = output.pdf
    for (const page of output.pages) this.pages.set(page.page, page)
    this.count = output.pageCount
    this.isIncomplete = output.incomplete
    if (!output.complete) return
    for (const page of this.pages.keys())
      if (page >= output.pageCount) this.pages.delete(page)
  }
}

/**
 * Pages, links, destinations and the PDF, if a page shows it. Two results without
 * pages are not equal, but wrong, unless `hasPages` is false.
 */
export function differences(
  viewer: Viewer,
  clean: Clean,
  { hasErrors = false, hasPages = true } = {}
): string[] {
  const found: string[] = []
  const { pages } = clean
  if (hasPages !== pages.length > 0)
    found.push(`a clean run with ${pages.length} pages`)
  if (hasErrors !== viewer.errors.length > 0)
    found.push(`errors: ${viewer.errors.slice(0, 3).join(" ") || "none"}`)
  if (viewer.count !== pages.length || viewer.pages.size !== pages.length)
    found.push(`${viewer.count} pages for ${pages.length}`)
  for (const { number, bytes, links, destinations } of pages) {
    const shown = viewer.pages.get(number - 1)
    if (!shown) continue
    const wanted = links.map(({ box, to }) => ({
      box: {
        ...box,
        width: Math.max(box.width, 0),
        height: Math.max(box.height, 0),
      },
      to,
    }))
    if (JSON.stringify(shown.links) !== JSON.stringify(wanted))
      found.push(`links of page ${number}`)
    if (JSON.stringify(shown.destinations) !== JSON.stringify(destinations))
      found.push(`destinations of page ${number}`)
    if (shown.parts[0] ? !isSame(shown.parts[0].list, bytes) : !shown.pdf)
      found.push(`page ${number}`)
    if (shown.parts[0] && !hasImages(viewer, shown.parts[0], clean))
      found.push(`images of page ${number}`)
  }
  const needsPdf = [...viewer.pages.values()].some(({ pdf }) => pdf)
  if (needsPdf && !isSame(viewer.pdf, clean.pdf)) found.push("the PDF")
  return found
}

/** Whether a page shows the files that its list names, as they are now. */
function hasImages(
  viewer: Viewer,
  { list, images }: Drawn["parts"][number],
  { files, home }: Clean
) {
  const wanted = [...readDisplayList(list).images]
  return (
    wanted.length === images.length &&
    wanted.every(([index, { file, page }]) => {
      const image = images.find((image) => image.index === index)
      const data = image && viewer.images.get(image.id)?.data
      if (!data || image.page !== Math.max(page, 1)) return false
      const { pathname } = new URL(file, `file://${folder}${home}`)
      const path = decodeURIComponent(pathname)
      return (
        !path.startsWith(folder) ||
        isSame(data, files.get(path.slice(folder.length)))
      )
    })
  )
}

const lettersIn = (text: string) =>
  [...text.normalize("NFKC")].filter((c) => /[\p{L}\p{N}]/u.test(c))

/**
 * Compares the letters and digits of each page's list with those that pdftotext
 * finds in the PDF. What the list has from OpenType fonts has to be there. The
 * rest can come from as many glyphs of older fonts, whose names do not always say
 * the letter, or from a figure if the page is shown from the PDF.
 */
export function compareText(viewer: Viewer, clean: Clean, pdf: Uint8Array) {
  const place = mkdtempSync(join(tmpdir(), "unitex-prove-"))
  let texts: string[]
  try {
    const file = join(place, "document.pdf")
    writeFileSync(file, pdf)
    texts = execFileSync("pdftotext", ["-raw", file, "-"], { maxBuffer: 1e9 })
      .toString()
      .split("\f")
      .slice(0, -1)
  } finally {
    rmSync(place, { recursive: true })
  }
  const result = { equal: 0, olderFonts: 0, figures: 0, wrong: [] as string[] }
  if (texts.length !== clean.pages.length)
    result.wrong.push(`${texts.length} pages for ${clean.pages.length}`)
  for (const [i, page] of clean.pages.entries()) {
    const list = readDisplayList(page.bytes!)
    let own = ""
    let others = 0
    for (const item of list.other) {
      if (item.type !== "glyphs") continue
      const font = list.fonts.get(item.font)!
      const { text = {} } = viewer.fonts.get(fontKey(font)) ?? {}
      const isOpenType = /\.(?:otf|ttf|ttc)$/i.test(font.filename)
      for (let at = 0; at < item.glyphs.length; at += 4) {
        const character = item.glyphs[at]!
        const glyph = glyphOf(character, item.glyphs[at + 1]!)
        // A private character says nothing, so the glyph's name has to.
        const isPublic = character > 32 && !/\p{Co}/u.test(charOf(character))
        if (!isOpenType) others++
        else own += isPublic ? charOf(character) : (text[glyph] ?? "")
      }
    }
    const count = new Map<string, number>()
    for (const c of lettersIn(texts[i] ?? ""))
      count.set(c, (count.get(c) ?? 0) + 1)
    for (const c of lettersIn(own)) count.set(c, (count.get(c) ?? 0) - 1)
    const lost = [...count].filter(([, n]) => n < 0)
    const rest = [...count.values()].reduce((sum, n) => sum + Math.max(n, 0), 0)
    if (lost.length > 0)
      result.wrong.push(`page ${i + 1} lacks ${lost.map(([c]) => c).join("")}`)
    else if (rest === 0) result.equal++
    else if (rest <= others) result.olderFonts++
    else if (viewer.pages.get(i)?.pdf || list.images.size > 0) result.figures++
    else result.wrong.push(`page ${i + 1} has ${rest} more`)
  }
  return result
}

const charOf = (character: number) =>
  character <= 0x10ffff ? String.fromCodePoint(character) : "\ue000"
