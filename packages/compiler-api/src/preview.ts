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
 * Page previews have no text to select or search. A PDF does.
 */
export const previewSchema = z.discriminatedUnion("kind", [
  svgPagesSchema,
  bitmapPagesSchema,
  typstVectorSchema,
  pdfSchema,
])
export type Preview = z.infer<typeof previewSchema>

/** The previews that can leave the browser. A bitmap cannot. */
export const wirePreviewSchema = z.discriminatedUnion("kind", [
  svgPagesSchema,
  typstVectorSchema,
  pdfSchema,
])
export type WirePreview = z.infer<typeof wirePreviewSchema>
