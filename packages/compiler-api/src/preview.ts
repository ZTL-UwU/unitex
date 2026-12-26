import { bytesSchema } from "@unitex/project-model"
import { z } from "zod"

import { pageBoxSchema } from "./location.ts"

/**
 * The browser's `ImageBitmap`, described here because this package has no DOM
 * types. The two are the same type to TypeScript, so a driver can pass a real
 * one in and the viewer can draw what it gets.
 */
export interface PageBitmap {
  readonly width: number
  readonly height: number
  close(): void
}

const bitmapSchema = z.custom<PageBitmap>((value) => {
  const bitmap = value as Partial<PageBitmap> | null | undefined
  return (
    typeof bitmap?.width === "number" &&
    typeof bitmap.height === "number" &&
    typeof bitmap.close === "function"
  )
}, "Expected an ImageBitmap")

/**
 * One page drawn to pixels. Whoever receives it owns the bitmap and closes it,
 * also when `version` shows that the page has moved on and it is not used.
 */
export const pageImageSchema = z.object({
  page: z.int().min(0),
  /** The `version` of the page it shows. */
  version: z.int(),
  /** Pixels per big point. */
  scale: z.number().positive(),
  bitmap: bitmapSchema,
})
export type PageImage = z.infer<typeof pageImageSchema>

const pageShape = {
  /** Counts from 0. */
  page: z.int().min(0),
  /** Differs whenever the page does. Never used twice in a session. */
  version: z.int(),
  /** In big points. */
  width: z.number().positive(),
  height: z.number().positive(),
  /** The document's own links. Check a `url` before opening it. */
  links: z.array(
    z.object({
      box: pageBoxSchema.omit({ page: true }),
      to: z.union([
        z.object({ url: z.string() }),
        z.object({ destination: z.string() }),
      ]),
    })
  ),
  /**
   * Places on this page that links name. A link names its target instead of
   * holding its position, so a page need not be sent again when a target moves.
   */
  destinations: z.array(
    z.object({ name: z.string(), x: z.number(), y: z.number() })
  ),
}

/** `svg` is a whole `<svg>` element, made from an untrusted document. */
export const svgPageSchema = z.object({ ...pageShape, svg: z.string() })
export type SvgPage = z.infer<typeof svgPageSchema>

/** `image` is null if the page has not been drawn: ask with `drawPages`. */
export const bitmapPageSchema = z.object({
  ...pageShape,
  image: pageImageSchema.nullable(),
})
export type BitmapPage = z.infer<typeof bitmapPageSchema>

/** A font for drawn pages. `fontPreparer` makes them from TeX's own. */
export const drawnFontSchema = z.object({
  /** The `fontKey` that lists give it. */
  key: z.string(),
  /** An OpenType file whose characters are glyph numbers: see `firstGlyph`. */
  data: bytesSchema,
  glyphs: z.int().min(2).max(65_535),
  /** What glyphs mean whose character does not say it, by their number. */
  text: z.record(z.string(), z.string()),
})
export type DrawnFont = z.infer<typeof drawnFontSchema>

/** A picture for drawn pages. One with the same name replaces it. */
export const drawnImageSchema = z.object({
  id: z.string(),
  type: z.enum(["png", "jpeg", "pdf"]),
  data: bytesSchema,
})
export type DrawnImage = z.infer<typeof drawnImageSchema>

/**
 * A display list on a page, as rtex packs it: read it with `readDisplayList`.
 * The list of a page is shown as it is. The list of a paragraph that was typeset
 * on its own says nothing about its place, so `rows` does.
 */
export const drawnPartSchema = z.object({
  list: bytesSchema,
  /**
   * Lines to show, by their number in the list, and where their baselines
   * start on the page, in the list's own unit. Null for the list of a page.
   */
  rows: z
    .array(z.object({ line: z.int().min(0), x: z.int(), y: z.int() }))
    .nullable(),
  /** Lines of a page's list to leave out, because other parts replace them. */
  hidden: z.array(z.int().min(0)),
  /** Which `DrawnImage` an image in the list is. Pages of a PDF count from 1. */
  images: z.array(
    z.object({ index: z.int(), id: z.string(), page: z.int().min(1) })
  ),
})
export type DrawnPart = z.infer<typeof drawnPartSchema>

/**
 * What a list cannot describe, such as a TikZ picture, comes from the PDF. Then
 * `pdf` says which of its pages lies below the parts. Its text in the `covered`
 * boxes is out of date, so they hide it.
 */
export const drawnPageSchema = z.object({
  ...pageShape,
  pdf: z
    .object({
      page: z.int().min(0),
      covered: z.array(pageBoxSchema.omit({ page: true })),
    })
    .nullable(),
  parts: z.array(drawnPartSchema),
})
export type DrawnPage = z.infer<typeof drawnPageSchema>

/**
 * - `full`: forget the pages shown before. Otherwise pages that are not listed
 *   stay as they are.
 * - `pageCount`: pages in the document as far as the engine has got.
 * - `complete`: the engine has got to the end. Only then are pages from
 *   `pageCount` on gone. Until then they may just not have been reached.
 * - `incomplete`: the engine knows that it could not draw something, such as
 *   text in a font it does not support. It may not know where. The exported PDF
 *   can still be right, so offer that. Holds until the next preview.
 */
const pagesShape = {
  full: z.boolean(),
  complete: z.boolean(),
  pageCount: z.int().min(0),
  incomplete: z.boolean(),
}
const svgPagesSchema = z.object({
  kind: z.literal("svg-pages"),
  ...pagesShape,
  pages: z.array(svgPageSchema),
})
const bitmapPagesSchema = z.object({
  kind: z.literal("bitmap-pages"),
  ...pagesShape,
  pages: z.array(bitmapPageSchema),
})
/**
 * Pages as the glyphs, lines and images they consist of. Fonts, images and the
 * PDF come once, with or before the first page that needs them, and stay until
 * the next full preview. `pdf` replaces the one before: pages that it changed are
 * in the same preview.
 */
const drawnPagesSchema = z.object({
  kind: z.literal("drawn-pages"),
  ...pagesShape,
  fonts: z.array(drawnFontSchema),
  images: z.array(drawnImageSchema),
  pdf: bytesSchema.optional(),
  pages: z.array(drawnPageSchema),
})
/** `full` starts the renderer again; otherwise `data` merges into its state. */
const typstVectorSchema = z.object({
  kind: z.literal("typst-vector"),
  full: z.boolean(),
  data: bytesSchema,
})
const pdfSchema = z.object({
  kind: z.literal("pdf"),
  data: bytesSchema,
  /**
   * The `.synctex.gz` that belongs to it, for jumps without the session. It
   * names files by absolute path. `root` is the project's folder in those paths.
   */
  synctex: z.object({ data: bytesSchema, root: z.string() }).optional(),
})

/**
 * What to show. Except for a PDF, a preview only says what changed since the
 * one before it in the same session. So a viewer applies all of them, in order,
 * including those of a compile that was cancelled later. A viewer that starts
 * empty asks for a full one with `CompileRequest.fullPreview`.
 *
 * SVG and bitmap pages have no text to select or search. The others do, except
 * for Typst's.
 */
export const previewSchema = z.discriminatedUnion("kind", [
  svgPagesSchema,
  bitmapPagesSchema,
  drawnPagesSchema,
  typstVectorSchema,
  pdfSchema,
])
export type Preview = z.infer<typeof previewSchema>

/** The previews that can leave the browser. A bitmap cannot. */
export const wirePreviewSchema = z.discriminatedUnion("kind", [
  svgPagesSchema,
  drawnPagesSchema,
  typstVectorSchema,
  pdfSchema,
])
export type WirePreview = z.infer<typeof wirePreviewSchema>
