/** What both recorders share: they make pages as a driver does. */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { DrawnFont, DrawnImage, DrawnPage } from "@unitex/compiler-api"
import {
  type DisplayList,
  fontPreparer,
  fontsOf,
  glyphOf,
  glyphSize,
  isDrawable,
  readDisplayList,
  spPerPoint,
} from "@unitex/compiler-api/display-list/driver"

/** Does what a driver would do: finds fonts and images, and makes pages. */
export class Maker {
  readonly images = new Map<string, DrawnImage>()
  protected version = 0
  private readonly fonts = new Map<string, DrawnFont>()
  private readonly read: (name: string) => Uint8Array<ArrayBuffer> | null
  private readonly prepare: ReturnType<typeof fontPreparer>

  /** `read` gets a font by its name, and any file by its path. */
  constructor(read: (name: string) => Uint8Array<ArrayBuffer> | null) {
    this.read = read
    this.prepare = fontPreparer({
      map: async () => Buffer.from(read("pdftex.map")!).toString("latin1"),
      read: async (name) => read(name),
    })
  }

  protected async canDraw(list: DisplayList): Promise<boolean> {
    if (!isDrawable(list)) return false
    for (const [key, font] of fontsOf(list)) {
      if (this.fonts.has(key)) continue
      const prepared = await this.prepare(font)
      if (!prepared) return false
      this.fonts.set(key, { key, ...prepared })
    }
    return true
  }

  protected partImages(images: DisplayList["images"]) {
    return [...images].map(([index, { file, page }]) => {
      const type = ({ ".png": "png", ".jpg": "jpeg", ".pdf": "pdf" } as const)[
        file.slice(-4)
      ]
      if (!type) throw new Error(`Unknown image: ${file}`)
      const data = this.read(file)
      if (!data) throw new Error(`No image: ${file}`)
      this.images.set(file, { id: file, type, data })
      return { index, id: file, page }
    })
  }

  async page(bytes: Uint8Array<ArrayBuffer>, page: number): Promise<DrawnPage> {
    const list = readDisplayList(bytes)
    const isDrawn = await this.canDraw(list)
    return {
      page,
      version: ++this.version,
      width: list.width / spPerPoint,
      height: list.height / spPerPoint,
      links: [],
      destinations: [],
      pdf: isDrawn ? null : { page, covered: [] },
      parts: isDrawn
        ? [
            {
              list: new Uint8Array(bytes),
              rows: null,
              hidden: [],
              images: this.partImages(list.images),
            },
          ]
        : [],
    }
  }

  /** Only the glyphs that are in use, so that the files are small. */
  async subsetFonts(pages: DrawnPage[]): Promise<DrawnFont[]> {
    const used = new Map<string, Set<number>>()
    for (const { parts } of pages) {
      for (const part of parts) {
        const list = readDisplayList(part.list)
        const keys = new Map(
          [...list.fonts].map(([id, font]) => [
            id,
            [...fontsOf({ ...list, fonts: new Map([[id, font]]) }).keys()][0]!,
          ])
        )
        const items = [
          list.other,
          ...list.lines.map(({ items }) => items),
        ].flat()
        for (const item of items) {
          if (item.type !== "glyphs") continue
          const key = keys.get(item.font)!
          const glyphs = used.get(key) ?? new Set()
          used.set(key, glyphs)
          for (let i = 0; i < item.glyphs.length; i += glyphSize) {
            glyphs.add(glyphOf(item.glyphs[i]!, item.glyphs[i + 1]!))
          }
        }
      }
    }
    return [...used].map(([key, glyphs]) => {
      const font = this.fonts.get(key)!
      return {
        ...font,
        data: subset(font.data, [...glyphs]),
        text: Object.fromEntries(
          Object.entries(font.text).filter(([glyph]) =>
            glyphs.has(Number(glyph))
          )
        ),
      }
    })
  }
}

function subset(data: Uint8Array, glyphs: number[]): Uint8Array<ArrayBuffer> {
  const folder = mkdtempSync(join(tmpdir(), "subset-"))
  try {
    const [from, to] = [join(folder, "from.otf"), join(folder, "to.otf")]
    writeFileSync(from, data)
    execFileSync(
      "python3",
      [
        "-m",
        "fontTools.subset",
        from,
        `--output-file=${to}`,
        `--gids=${glyphs.join()}`,
        "--retain-gids",
        "--no-recalc-timestamp",
        "--no-prune-codepage-ranges",
        `--unicodes=${glyphs.map((g) => (0xf0000 + g - 1).toString(16)).join()}`,
      ],
      {
        // It warns about the dates in TeX's fonts.
        stdio: "pipe",
      }
    )
    return new Uint8Array(readFileSync(to))
  } finally {
    rmSync(folder, { recursive: true })
  }
}
