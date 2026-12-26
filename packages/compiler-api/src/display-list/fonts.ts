import { fontKey, type ListFont } from "./format.ts"
import { prepareSfnt, type PreparedFont } from "./sfnt.ts"
import { prepareType1 } from "./type1.ts"

export type { PreparedFont }

/** A line of TeX's font map: which outlines belong to a font's metrics. */
interface MapEntry {
  file: string
  encoding: string | undefined
  slant: number
  extend: number
}

/**
 * What a font's name can say that its file and our numbers do not: LuaTeX draws
 * it in another way, or takes another instance from the file.
 */
const special = /[:;](?:embolden|effect|axis|instance|color)=/i

/** Whether the outlines alone show the font as TeX draws it. */
export const isPlain = ({ name }: ListFont) => !special.test(name)

/** Where fonts come from. For files that are not there, `read` gives null. */
export interface FontSource {
  /** The text of `pdftex.map`. Only read if a font needs it. */
  map(): Promise<string>
  /** A file as rtex names it, or by its name alone, such as `cmr10.pfb`. */
  read(name: string): Promise<Uint8Array | null>
}

/**
 * Makes fonts that a browser can load from those that TeX uses. Each only once:
 * keep the function for as long as the files stay the same. Gives null for a
 * font that cannot be drawn like this. The pages with it come from the PDF.
 */
export function fontPreparer(
  source: FontSource
): (font: ListFont) => Promise<PreparedFont | null> {
  const known = new Map<string, Promise<PreparedFont | null>>()
  let map: Promise<Map<string, string>> | undefined

  const prepare = async (font: ListFont) => {
    if (font.filename) {
      const file = await source.read(font.filename)
      return file && prepareSfnt(file, font.subfont)
    }
    map ??= source.map().then(readMap)
    const line = (await map).get(font.name)
    const entry = line === undefined ? null : readEntry(line)
    if (!entry) return null
    const [file, encoding] = await Promise.all([
      source.read(entry.file),
      entry.encoding ? source.read(entry.encoding) : undefined,
    ])
    if (!file || encoding === null) return null
    return prepareType1(file, encoding && readEncoding(encoding), entry)
  }
  return (font) => {
    const key = fontKey(font)
    let prepared = known.get(key)
    if (!prepared) {
      prepared = prepare(font).catch((error: unknown) => {
        // A broken file. Anything else, such as no network, can get better.
        if (error instanceof TypeError || error instanceof RangeError) return null
        known.delete(key)
        throw error
      })
      known.set(key, prepared)
    }
    return prepared
  }
}

/** The lines of a map by the name they start with. There are 40,000. */
function readMap(text: string): Map<string, string> {
  const lines = new Map<string, string>()
  for (const line of text.split("\n")) {
    const name = /^[^\s%#*;]+/.exec(line)?.[0]
    if (name && !lines.has(name)) lines.set(name, line)
  }
  return lines
}

function readEntry(line: string): MapEntry | null {
  const entry = { file: "", encoding: undefined as string | undefined }
  const change = (name: string) =>
    Number(new RegExp(`([-+.\\d]+)\\s+${name}`).exec(line)?.[1])
  // Without the quoted part, which holds the changes.
  for (const [, name] of line
    .replace(/"[^"]*"/g, " ")
    .matchAll(/<[<[]?\s*(\S+)/g)) {
    if (/\.enc$/i.test(name!)) entry.encoding = name
    else entry.file = name!
  }
  if (!/\.pf[ab]$/i.test(entry.file)) return null
  const [slant, extend] = [change("SlantFont"), change("ExtendFont")]
  return {
    ...entry,
    slant: Number.isFinite(slant) ? slant : 0,
    extend: Number.isFinite(extend) ? extend : 1,
  }
}

/** The names in an encoding: `/Name [ /a /b … ] def`. */
function readEncoding(file: Uint8Array): string[] {
  let text = ""
  for (const byte of file) text += String.fromCharCode(byte)
  const list = text.replace(/%.*/g, "").match(/\[([^\]]*)\]/)?.[1] ?? ""
  return Array.from(list.matchAll(/\/([^\s/]*)/g), ([, name]) => name!)
}
