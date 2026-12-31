import type { Matrix } from "./geometry.ts"
import type { Shading, Style } from "./resources.ts"

/**
 * Display lists: the glyphs, rules, images, colours and drawings of a page or of
 * a paragraph, at the exact places where TeX put them. This is revision 1 of the
 * format in rtex's docs/display-list.md, without what we do not need, and with
 * the drawings of our own engine, which are described at `tags`.
 *
 * Lengths are in TeX's scaled points from the top-left corner, and `y` grows
 * downward.
 */
export interface DisplayList {
  /** The page's size, or the box's size if this is not a page. */
  readonly width: number
  readonly height: number
  readonly isPage: boolean
  /** Those that glyphs in the list have. */
  readonly fonts: ReadonlyMap<number, ListFont>
  /** Where the images come from, by index. rtex says this only for pages. */
  readonly images: ReadonlyMap<number, { file: string; page: number }>
  /** Why the list does not describe everything. Empty if it does. */
  readonly flags: readonly string[]
  /** What is in no line, such as headers. Drawn before the lines. */
  readonly other: readonly Item[]
  readonly lines: readonly Line[]
}

export interface ListFont {
  readonly size: number
  /** Which font of a collection, from 1. 0 if the file is not a collection. */
  readonly subfont: number
  /** In thousandths. 0 and 1000 mean unchanged for the last two. */
  readonly slant: number
  readonly extend: number
  readonly squeeze: number
  /** Empty for a font that TeX knows by its metrics alone, such as `cmr10`. */
  readonly filename: string
  readonly name: string
}

export interface Line {
  readonly x: number
  readonly baseline: number
  readonly width: number
  readonly height: number
  readonly depth: number
  /** The piece of source it comes from, and which of its rows it is. */
  readonly unit: number | null
  readonly row: number
  readonly items: readonly Item[]
}

export type Item =
  | {
      readonly type: "glyphs"
      readonly font: number
      readonly baseline: number
      /** In millionths. */
      readonly expansion: number
      /** For each glyph: character, index in the font or -1, x, advance. */
      readonly glyphs: Int32Array
    }
  | {
      readonly type: "rule"
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }
  | {
      readonly type: "image"
      readonly index: number
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
    }
  | {
      readonly type: "color"
      readonly stack: number
      readonly command: "set" | "push" | "pop" | "keep"
      /** PDF operators, such as `1 0 0 rg 1 0 0 RG`. */
      readonly data: string
    }
  | { readonly type: "save" | "restore" }
  | {
      /** Transforms what follows, around this point. `y` grows upward here. */
      readonly type: "matrix"
      readonly x: number
      readonly y: number
      readonly matrix: readonly [number, number, number, number]
    }
  /** Transforms what follows. `y` grows downward, as everywhere else. */
  | { readonly type: "transform"; readonly matrix: Matrix }
  /** How what follows is drawn. `save` and `restore` are about this too. */
  | { readonly type: "style"; readonly style: Partial<Style> }
  | Path
  /** Covers all that the clips leave. */
  | { readonly type: "shading"; readonly shading: Shading }
  | {
      /**
       * Lets what follows through where this form is light, until `restore` or
       * the next one. Null ends it.
       */
      readonly type: "mask"
      readonly form: Form | null
      readonly x: number
      readonly y: number
    }
  | {
      /**
       * What follows, up to `groupEnd`, becomes one picture inside this box and
       * then goes onto the page with the alpha for areas.
       */
      readonly type: "group"
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
      /** It cannot go onto the page piece by piece. */
      readonly blends: boolean
    }
  | { readonly type: "groupEnd" }
  /** Something that only the PDF shows, such as a pattern. */
  | { readonly type: "unknown"; readonly what: string }

export type Rule = "nonzero" | "evenodd"

/** An outline: filled, then drawn as a line, then a clip for what follows. */
export interface Path {
  readonly type: "path"
  /** Steps from `pathSteps`, each with the places that it needs. */
  readonly path: Float64Array
  readonly fill: Rule | null
  readonly stroke: boolean
  readonly clip: Rule | null
}
/** Followed by 2, 2, 6 and no numbers. */
export const pathSteps = { moveTo: 0, lineTo: 1, curveTo: 2, close: 3 } as const

/** A saved box that is a mask. Its place is its top left corner. */
export interface Form {
  readonly width: number
  readonly height: number
  /** How far it can reach beyond its box. */
  readonly margin: number
  readonly items: readonly Item[]
}

/** Numbers per glyph in `glyphs`. */
export const glyphSize = 4

/** Scaled points in a big point, the unit of our pages. */
export const spPerPoint = (72.27 / 72) * 65536

/**
 * Each record has a tag, the length of the rest in 4 bytes, and the rest. Those
 * from `drawing` on come only from our own engine:
 *
 * - `drawing`: PDF operators as the document has them. A byte for how LuaTeX
 *   writes them (see `modes`), its position (x, y) and the operators.
 * - `resource`: what a name in later operators of the same page or form stands
 *   for. Its kind, such as `ExtGState`, the name and PDF's dictionary.
 * - `form`: a saved box, whose records follow up to `formEnd`. Forms are in each
 *   other, and one that is used twice is there twice. A byte that is 0 if it is
 *   on the page and 1 if it is the soft mask of the last resource; its place and
 *   size there; its own width and height; how far it can reach beyond them; and
 *   PDF's attributes. Its records count from its own top left corner.
 * - `picture`: an image with its place, its size, its page and its file, so that
 *   a list has no number that means something else in another run. The reader
 *   numbers them itself.
 */
export const tags = {
  meta: 0x01,
  font: 0x02,
  flag: 0x03,
  line: 0x10,
  lineEnd: 0x11,
  lineUnit: 0x12,
  glyphs: 0x20,
  rule: 0x21,
  color: 0x22,
  literal: 0x23,
  unsupported: 0x24,
  image: 0x26,
  imageInfo: 0x27,
  matrix: 0x28,
  drawing: 0x29,
  resource: 0x2a,
  form: 0x2b,
  formEnd: 0x2c,
  picture: 0x2d,
  end: 0xff,
} as const

export const magic = 0x4c445452 // "RTDL", little-endian
export const revision = 1
export const noGlyph = 0xffffffff
export const commands = ["set", "push", "pop", "keep"] as const

/** Names the outlines that a font needs. The size is not part of it. */
export const fontKey = ({ filename, subfont, name }: ListFont) =>
  filename ? `${filename}#${subfont}` : `tfm:${name}`

/**
 * Fonts that TeX knows by their metrics have no glyph numbers. In the fonts
 * that `prepareFont` makes, glyph 0 is empty and character 0 is glyph 1.
 */
export const glyphOf = (character: number, index: number) =>
  index >= 0 ? index : character + 1

/**
 * Prepared fonts have their glyphs in a private range of Unicode, so that a
 * browser draws exactly the glyph that TeX chose.
 */
export const firstGlyph = 0xf0000 // Glyph 1. Every font fits into this plane.

/**
 * What a font's name can say that its file and our numbers do not: LuaTeX draws
 * it in another way, or takes another instance from the file.
 */
const special = /[:;](?:embolden|effect|axis|instance|color)=/i

/** Whether the outlines alone show the font as TeX draws it. */
export const isPlain = ({ name }: ListFont) => !special.test(name)
