/**
 * The families in a font file, as `text(font: "…")` wants them. Nothing for a
 * file that is damaged or no font.
 */
export function fontFamilies(bytes: Uint8Array): string[] {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    const isCollection = data.getUint32(0) === tag("ttcf")
    const count = isCollection ? Math.min(data.getUint32(8), 64) : 1
    const names = Array.from({ length: count }, (_, i) =>
      familyAt(data, isCollection ? data.getUint32(12 + 4 * i) : 0)
    )
    return [...new Set(names.filter((name) => name !== null))]
  } catch {
    // It points behind its own end.
    return []
  }
}

const tag = (name: string) =>
  [...name].reduce((sum, char) => sum * 256 + char.charCodeAt(0), 0)

function familyAt(data: DataView, font: number): string | null {
  const tables = data.getUint16(font + 4)
  for (let i = 0; i < tables; i++) {
    const entry = font + 12 + 16 * i
    if (data.getUint32(entry) === tag("name")) {
      return familyIn(data, data.getUint32(entry + 8))
    }
  }
  return null
}

const windows = 3
const english = 0x409

function familyIn(data: DataView, table: number): string | null {
  const count = data.getUint16(table + 2)
  const strings = table + data.getUint16(table + 4)
  let best: { name: string; rank: number } | null = null
  for (let i = 0; i < count; i++) {
    const [platform, , language, id, length, offset] = [0, 2, 4, 6, 8, 10].map(
      (at) => data.getUint16(table + 6 + 12 * i + at)
    ) as [number, number, number, number, number, number]
    // Typst goes by this name, too, and not by the newer "typographic" one.
    if (id !== 1) continue
    const isWide = platform !== 1
    const rank = platform !== windows ? 0 : language === english ? 2 : 1
    if (best && best.rank >= rank) continue
    let name = ""
    for (let at = 0; at < length; at += isWide ? 2 : 1) {
      const place = strings + offset + at
      name += String.fromCharCode(
        isWide ? data.getUint16(place) : data.getUint8(place)
      )
    }
    best = { name, rank }
  }
  return best && withoutStyle(best.name)
}

/** "Libertinus Serif Semibold" belongs to "Libertinus Serif" for Typst. */
const withoutStyle = (name: string) =>
  name.replace(
    /(?:[\s-](?:thin|(?:extra|ultra|semi|demi)?[\s-]?(?:light|bold|condensed|expanded)|regular|book|medium|black|heavy|italic|oblique|roman))+$/i,
    ""
  )
