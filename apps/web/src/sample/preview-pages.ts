import type { SvgPage } from "@unitex/compiler-api"

/**
 * A made-up paper of any length, as SVG and as pixels. Both come from one list
 * of things to draw, with positions in points.
 */
type Item =
  | { text: string; x: number; y: number; size: number; bold?: boolean }
  | { line: [number, number][]; dash?: number[] }

export type PageInfo = Pick<
  SvgPage,
  "width" | "height" | "links" | "destinations"
> & {
  items: Item[]
}

/**
 * - `start`
 * - `edit`: other words on page 1
 * - `grow`: page 1 is taller too
 * - `insert`: a page is added in front too, which changes every page number
 */
export const steps = ["start", "edit", "grow", "insert"] as const
export type Step = (typeof steps)[number]

const [width, height] = [595.28, 841.89]
const [left, right] = [77, width - 77]
const bodySize = 10.5
const font = (size: number, bold?: boolean) =>
  `${bold ? "bold " : ""}${size}px serif`

const titles = ["Methods", "Results", "Discussion", "Stations", "Instruments"]
const sentences = [
  "Each station was visited every 45 minutes for 13 hours, which covers a full semidiurnal cycle.",
  "Mixing was strongest on the late ebb at every station.",
  "At the mouth the water column was mixed from surface to bed for two hours.",
  "At the head it stayed layered through the whole cycle.",
  "Casts closer than two metres to the bed were left out, because the sensor cage disturbs the flow there.",
  "Between spring and neap tide the efficiency changed by a factor of three.",
  "Most of this change happened within two days.",
  "Profiles are ordered from the mouth of the estuary to its head.",
]

const measure = new OffscreenCanvas(1, 1).getContext("2d")!
function wrap(text: string): string[] {
  measure.font = font(bodySize)
  const lines = [""]
  for (const word of text.split(" ")) {
    const longer = `${lines.at(-1)} ${word}`.trim()
    if (measure.measureText(longer).width <= right - left) {
      lines[lines.length - 1] = longer
    } else lines.push(word)
  }
  return lines
}

/** `section` counts from 1 and stays the same when a page is added in front. */
function describe(section: number, number: number, step: Step): PageInfo {
  const items: Item[] = []
  const links: PageInfo["links"] = []
  let y = 92
  const write = (text: string) => {
    for (const line of wrap(text)) {
      items.push({ text: line, x: left, y, size: bodySize })
      y += 15
    }
    y += 8
  }
  const heading = (text: string) => {
    items.push({ text, x: left, y, size: 15, bold: true })
    y += 26
  }
  const link = (text: string, to: PageInfo["links"][number]["to"]) => {
    measure.font = font(bodySize)
    const { width } = measure.measureText(text)
    links.push({ box: { x: left, y: y - 11, width, height: 14 }, to })
    items.push({ text, x: left, y, size: bodySize })
    y += 15
  }

  if (section === 0) {
    heading("Summary")
    write("This page was added in front of all others.")
  } else {
    heading(`${section} ${titles[section % titles.length]}`)
    if (section === 1) {
      write(
        step === "start"
          ? "We measured salinity and temperature at six stations along the north channel during one spring tide and one neap tide in 2026."
          : "We measured salinity at eight stations."
      )
      link("See section 60.", { destination: "section.60" })
      link("https://example.org/tides", { url: "https://example.org/tides" })
      link("Write to us", { url: "mailto:tides@example.org" })
      y += 8
    }
    write(`Station ${section} lies ${section * 3} km from the sea.`)
    for (let paragraph = 0; paragraph < 3; paragraph++) {
      const first = section * 5 + paragraph * 3
      const text = [0, 1, 2, 3].map(
        (i) => sentences[(first + i * (section % 3 || 1)) % sentences.length]
      )
      write(text.join(" "))
      if (paragraph > 0) continue

      y += 6
      items.push({
        line: [
          [left + 40, y],
          [left + 40, y + 120],
          [right - 40, y + 120],
        ],
      })
      for (const station of [0, 1, 2]) {
        const line = Array.from({ length: 61 }, (_, i): [number, number] => [
          left + 40 + i * 5.5,
          y +
            50 +
            station * 20 -
            32 * Math.sin(i / 7.6 - station * 0.5 + section),
        ])
        items.push({ line, dash: [[], [5, 3], [1.5, 2.5]][station] })
      }
      y += 142
      write("Figure 1: Salinity at mid depth over one tidal cycle.")
    }
  }
  const isTall = section === 1 && (step === "grow" || step === "insert")
  const pageHeight = isTall ? 1100 : height
  items.push({
    text: String(number),
    x: width / 2 - 4,
    y: pageHeight - 48,
    size: bodySize,
  })
  return {
    width,
    height: pageHeight,
    items,
    links,
    destinations: [
      { name: `section.${section}`, x: left, y: 78 },
      { name: `page.${number}`, x: 0, y: 0 },
    ],
  }
}

export function samplePage(page: number, step: Step): PageInfo {
  const added = step === "insert" ? 1 : 0
  return describe(page + 1 - added, page + 1, step)
}

const escape = (text: string) => text.replaceAll("&", "&amp;")

export function toSvg({ width, height, items }: PageInfo): string {
  const content = items.map((item) =>
    "text" in item
      ? `<text x="${item.x}" y="${item.y}" font-size="${item.size}"${item.bold ? ' font-weight="bold"' : ""}>${escape(item.text)}</text>`
      : `<polyline points="${item.line.join(" ")}" fill="none" stroke="black" stroke-dasharray="${item.dash ?? ""}"/>`
  )
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}" font-family="serif">${content.join("")}</svg>`
}

export function toBitmap(
  { width, height, items }: PageInfo,
  scale: number
): ImageBitmap {
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale))
  )
  const context = canvas.getContext("2d")!
  context.fillStyle = "white"
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.scale(scale, scale)
  context.fillStyle = "black"
  for (const item of items) {
    if ("text" in item) {
      context.font = font(item.size, item.bold)
      context.fillText(item.text, item.x, item.y)
      continue
    }
    context.setLineDash(item.dash ?? [])
    context.beginPath()
    for (const [x, y] of item.line) context.lineTo(x, y)
    context.stroke()
  }
  return canvas.transferToImageBitmap()
}
