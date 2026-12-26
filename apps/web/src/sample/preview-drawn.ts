import type { DrawnFont, DrawnPage } from "@unitex/compiler-api"
import {
  type DisplayList,
  glyphSize,
  type Item,
  type Line,
  type ListFont,
  readDisplayList,
  spPerPoint,
} from "@unitex/compiler-api/display-list"
import { writeDisplayList } from "@unitex/compiler-api/display-list/write"
import lettersBin from "@unitex/preview/samples/drawn/letters.bin?url&no-inline"
import lettersFonts from "@unitex/preview/samples/drawn/letters.fonts?url&no-inline"
import lettersPdf from "@unitex/preview/samples/drawn/letters.pdf?url&no-inline"
import { loadSample } from "@unitex/preview/samples/drawn/load.ts"

import type { PageInfo } from "./preview-pages.ts"

const files = { bin: lettersBin, fonts: lettersFonts, pdf: lettersPdf }

/** A font, and for its characters the glyph and the width in ems. */
interface Letters {
  font: ListFont
  glyphs: Map<number, { glyph: number; width: number }>
}

/** Makes the glyphs of pages, with letters that TeX has set. */
export class DrawnPages {
  readonly fonts: DrawnFont[]
  private readonly regular: Letters
  private readonly bold: Letters

  private constructor(fonts: DrawnFont[], [regular, bold]: Letters[]) {
    this.fonts = fonts
    this.regular = regular!
    this.bold = bold!
  }

  static async load(): Promise<DrawnPages> {
    const { start } = await loadSample(async (ending) => {
      const response = await fetch(files[ending])
      return new Uint8Array(await response.arrayBuffer())
    })
    const { fonts, lines } = readDisplayList(start.pages[0]!.parts[0]!.list)
    const letters = [...fonts].map(([id, font]): Letters => {
      const glyphs: Letters["glyphs"] = new Map()
      for (const item of lines.flatMap(({ items }) => items)) {
        if (item.type !== "glyphs" || item.font !== id) continue
        for (let i = 0; i < item.glyphs.length; i += glyphSize) {
          const [char, glyph, , width] = item.glyphs.subarray(i, i + glyphSize)
          glyphs.set(char!, { glyph: glyph!, width: width! / font.size })
        }
      }
      return { font, glyphs }
    })
    return new DrawnPages(start.fonts, letters)
  }

  parts({ width, height, items }: PageInfo): DrawnPage["parts"] {
    const fonts = new Map<number, ListFont>()
    const other: Item[] = []
    const lines: Line[] = []
    for (const item of items) {
      if ("line" in item) {
        other.push(...rulesOf(item.line))
        continue
      }
      const { font, glyphs } = item.bold ? this.bold : this.regular
      const size = item.size * spPerPoint
      const id = Math.round(item.size * 10) + (item.bold ? 1000 : 0)
      fonts.set(id, { ...font, size: Math.round(size) })
      const placed: number[] = []
      let x = item.x * spPerPoint
      for (const character of item.text) {
        const char = character.codePointAt(0)!
        const found = glyphs.get(char)
        const advance = (found?.width ?? 1 / 3) * size
        if (found) placed.push(char, found.glyph, x, advance)
        x += advance
      }
      const baseline = Math.round(item.y * spPerPoint)
      lines.push({
        x: Math.round(item.x * spPerPoint),
        baseline,
        width: Math.round(x - item.x * spPerPoint),
        height: Math.round(0.7 * size),
        depth: Math.round(0.2 * size),
        unit: null,
        row: 0,
        items: [
          {
            type: "glyphs",
            font: id,
            baseline,
            expansion: 0,
            glyphs: Int32Array.from(placed, Math.round),
          },
        ],
      })
    }
    const list: DisplayList = {
      width: Math.round(width * spPerPoint),
      height: Math.round(height * spPerPoint),
      isPage: true,
      fonts,
      images: new Map(),
      flags: [],
      other,
      lines,
    }
    return [
      { list: writeDisplayList(list), rows: null, hidden: [], images: [] },
    ]
  }
}

/** Straight lines as TeX draws them, and curves as dots. */
function rulesOf(line: [number, number][]): Item[] {
  return line.flatMap(([x, y], i) => {
    const [endX, endY] = line[i + 1] ?? [x, y]
    const isStraight = endX === x || endY === y
    return {
      type: "rule",
      x: Math.round(x * spPerPoint),
      y: Math.round(y * spPerPoint),
      width: Math.round(((isStraight ? endX - x : 0) + 1) * spPerPoint),
      height: Math.round(((isStraight ? endY - y : 0) + 1) * spPerPoint),
    } as const
  })
}
