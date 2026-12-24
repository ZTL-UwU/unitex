import { get_font_info } from "@myriaddreamin/typst-ts-web-compiler"
import type { Diagnostic } from "@unitex/compiler-api"
import type { Bytes, FileContent, ProjectPath } from "@unitex/project-model"

import { Coverage, findGaps, type Gap, type Runs } from "./glyphs.ts"
import { fontMessages } from "./text.ts"

/** For all fonts of a project together. */
const maxProjectBytes = 64 * 2 ** 20

/** The extensions that Typst looks for, whatever their letter case. */
export const isFontFile = (path: string) => /\.(ttf|otf|ttc|otc)$/i.test(path)

/** The fonts of a session, and what they can show. */
export class Fonts {
  readonly #shipped: Bytes[]
  #project: Bytes[] = []
  /** Loaded when needed, such as the CJK fonts. */
  extra: Bytes[] = []
  /** The font files of the project that are not used. */
  problems: Diagnostic[] = []

  /** Null for a file that cannot be used. */
  readonly #read = new WeakMap<Bytes, Runs[] | null>()
  #coverage: Coverage | null = null
  #gaps = new WeakMap<FileContent, Gap[]>()

  constructor(shipped: Bytes[]) {
    this.#shipped = shipped
  }

  /**
   * All fonts, for Typst to use from now on. Of two that fit equally it takes
   * the first, so this is the order of its command line.
   */
  use(): Bytes[] {
    this.#coverage = null
    this.#gaps = new WeakMap()
    return this.#all
  }

  setProject(files: ReadonlyMap<ProjectPath, FileContent>) {
    this.#project = []
    this.problems = []
    let total = 0
    for (const path of [...files.keys()].filter(isFontFile).sort()) {
      const { bytes } = files.get(path) as { bytes?: Bytes }
      const isTooLarge = bytes && total + bytes.length > maxProjectBytes
      if (bytes && !isTooLarge && this.#runsOf(bytes)) {
        this.#project.push(bytes)
        total += bytes.length
        continue
      }
      this.problems.push({
        severity: "warning",
        message: fontMessages[isTooLarge ? "too-large" : "damaged"](path),
        file: { in: "project", path },
        range: null,
        hints: [],
      })
    }
  }

  /** The characters of a text that no font has. */
  gapsOf(content: FileContent & { kind: "text" }, isTypst: boolean): Gap[] {
    let gaps = this.#gaps.get(content)
    if (!gaps) {
      this.#coverage ??= new Coverage(
        this.#all.flatMap((font) => this.#runsOf(font) ?? [])
      )
      gaps = findGaps(content.text, this.#coverage, isTypst)
      this.#gaps.set(content, gaps)
    }
    return gaps
  }

  get #all() {
    return [...this.#shipped, ...this.#project, ...this.extra]
  }

  #runsOf(font: Bytes) {
    let runs = this.#read.get(font)
    if (runs === undefined) {
      runs = readFont(font)
      this.#read.set(font, runs)
    }
    return runs
  }
}

/** The characters of each font in the file, or null if it cannot be used. */
function readFont(bytes: Bytes): Runs[] | null {
  if (!isIntact(bytes)) return null
  const { info } = get_font_info(bytes) as { info: { coverage: Runs }[] }
  return info.length > 0 ? info.map(({ coverage }) => coverage) : null
}

/**
 * Typst accepts a file that was cut off, and then shows nothing for its text.
 * Damaged outlines can even crash it. So this looks for both.
 */
export function isIntact(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    const starts = [0]
    if (tagAt(view, 0) === "ttcf") {
      starts.length = 0
      const count = view.getUint32(8)
      for (let i = 0; i < count; i++) starts.push(view.getUint32(12 + 4 * i))
    }
    return starts.every((start) => tablesAreIntact(view, start))
  } catch (error) {
    // Reading after the end.
    if (error instanceof RangeError) return false
    throw error
  }
}

function tablesAreIntact(view: DataView, start: number): boolean {
  const count = view.getUint16(start + 4)
  for (let i = 0; i < count; i++) {
    const entry = start + 12 + 16 * i
    const offset = view.getUint32(entry + 8)
    const length = view.getUint32(entry + 12)
    if (offset + length > view.byteLength) return false
    // Tools that edit fonts leave wrong sums in other tables, which is harmless.
    if (/^(glyf|loca|CFF |CFF2)$/.test(tagAt(view, entry))) {
      const sum = view.getUint32(entry + 4)
      if (sumOf(view, offset, length) !== sum) return false
    }
  }
  return count > 0
}

const tagAt = (view: DataView, at: number) =>
  String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)))

function sumOf(view: DataView, offset: number, length: number): number {
  let sum = 0
  const words = length >> 2
  for (let i = 0; i < words; i++) {
    sum = (sum + view.getUint32(offset + 4 * i)) | 0
  }
  // The rest counts as if zeros followed.
  for (let i = words * 4; i < length; i++) {
    sum = (sum + (view.getUint8(offset + i) << (24 - 8 * (i % 4)))) | 0
  }
  return sum >>> 0
}
