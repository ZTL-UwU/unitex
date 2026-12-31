import type { PageBox, PageLocation, Preview } from "@unitex/compiler-api"
import { Jumps, lineRows } from "@unitex/compiler-api/display-list/driver"
import { readDisplayList } from "@unitex/compiler-api/display-list"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { fetchSample } from "../sources/drawn-samples.ts"
import type { Sample } from "../../samples/drawn/load.ts"
import { createPreview, type PreviewController } from "./viewer.ts"

let box: HTMLElement
let preview: PreviewController
let clicks: PageLocation[]
const onNeedFull = vi.fn()

beforeEach(() => {
  clicks = []
  onNeedFull.mockClear()
  box = document.createElement("div")
  // Tailwind's classes are not here.
  box.innerHTML = `<style>
    .preview-pages { height: 600px; overflow: auto; position: relative }
    .preview-pages .relative { position: relative }
    .preview-pages .absolute { position: absolute }
    .preview-pages .inset-0 { inset: 0 }
    .preview-pages .size-full { width: 100%; height: 100% }
  </style>`
  box.style.width = "800px"
  document.body.append(box)
  preview = createPreview({
    onNeedFull,
    onPageClick: (location) => clicks.push(location),
  })
  preview.mount(box)
})
afterEach(() => {
  preview.dispose()
  box.remove()
})

const sheet = (page: number) =>
  box.querySelector<HTMLElement>(`[aria-label="Page ${page + 1}"]`)!
const rowsOn = (page: number) => [
  ...sheet(page).querySelectorAll<HTMLElement>(".preview-row"),
]
const textOn = (page: number) =>
  rowsOn(page)
    .map((row) => row.textContent)
    .join("\n")
const drawn = async (page: number, text: string | RegExp) =>
  expect.poll(() => textOn(page)).toMatch(text)

async function open(name: string): Promise<Sample> {
  const sample = await fetchSample(name)
  preview.show(sample.start)
  await expect.poll(() => rowsOn(0).length).toBeGreaterThan(0)
  return sample
}

function select(from: HTMLElement, to: HTMLElement): void {
  getSelection()!.setBaseAndExtent(from, 0, to, to.childNodes.length)
}

describe("text", () => {
  test("lies over the words that are drawn", async () => {
    const { start } = await open("text")
    const texts = new Map(start.fonts.map(({ key, text }) => [key, text]))
    const list = readDisplayList(start.pages[0]!.parts[0]!.list)
    const page = sheet(0).getBoundingClientRect()
    const scale = page.width / start.pages[0]!.width
    let count = 0
    const elements = new Map(rowsOn(0).map((row) => [row.textContent, row]))
    for (const line of list.lines) {
      for (const row of lineRows(list, line, (key) => texts.get(key) ?? {})) {
        const text = row.words.map((word) => word.text).join(" ")
        const spans = [...elements.get(text)!.children]
        for (const [i, word] of row.words.entries()) {
          const place = spans[i]!.getBoundingClientRect()
          const left = page.left + (row.x + word.x) * scale
          expect(Math.abs(place.left - left), word.text).toBeLessThan(1.5)
          expect(place.width).toBeGreaterThan(word.width * scale - 1.5)
          const baseline = page.top + row.y * scale
          expect(place.top).toBeLessThan(baseline)
          expect(place.bottom).toBeGreaterThan(baseline)
          count++
        }
      }
    }
    expect(count).toBeGreaterThan(130)
  })

  test("is selected with its ligatures, accents and hyphens", async () => {
    await open("text")
    const rows = rowsOn(0)
    select(rows[0]!, rows.at(-1)!)
    // This is also what the browser copies.
    const text = getSelection()!.toString()
    const words = text.replace(/-\n/g, "").replace(/\s+/g, " ")
    for (const word of [
      "difficult waterfalls",
      "sufficiently",
      "Café, naïve, Übermut",
      "Łódź",
      "efficient fjords",
    ]) {
      expect(words).toContain(word)
    }
    // Nothing says which hyphens are TeX's own, so all of them stay.
    const divided = text.match(/\p{L}+-\n\p{Ll}+/gu)!
    expect(divided.length).toBeGreaterThan(3)
  })

  test("follows the columns, not the height on the page", async () => {
    await open("text")
    const text = textOn(0).replace(/-\n/g, "").replace(/\s+/g, " ")
    const places = ["Of rivers", "Afterwards", "Of bridges", "wooden"]
      .concat("The last paragraph", "throughout the construction")
      .map((words) => text.indexOf(words))
    expect(places).not.toContain(-1)
    expect(places).toEqual(places.toSorted((a, b) => a - b))
  })

  test("of rows that were typeset again stays in its order", async () => {
    const { start } = await open("text")
    const before = textOn(0)
    const [page] = start.pages
    const [part] = page!.parts
    const { lines } = readDisplayList(part!.list)
    const again = [4, 5, 6, lines.length - 8, lines.length - 1]
    const rows = again.map((line) => {
      const { x, baseline } = lines[line]!
      return { line, x, y: baseline }
    })
    const parts = [
      { ...part!, hidden: again },
      { ...part!, rows },
    ]
    const wait = expect.poll(() => rowsOn(0)[0])
    const [old] = rowsOn(0)
    preview.show({
      ...start,
      full: false,
      fonts: [],
      pages: [{ ...page!, version: 50, parts }],
    })
    await wait.not.toBe(old)
    expect(textOn(0)).toBe(before)
  })

  test("of formulas makes sense", async () => {
    await open("math")
    const text = textOn(0)
    expect(text).toContain("Let ε > 0 and f : R → C")
    expect(text).toContain("α ≤ β ∈ Γ")
    expect(text).toContain("(ξ) ≠ g̃(x")
    expect(text).toContain("{ x | x ⊄ ∅ } is x ↦ A ⊗ g")
    expect(text).toMatch(/∑/)
    expect(text).toContain("Type 1 text: official fjord, soufflé, Größe")
    // Glyphs without a meaning of their own must not show up as boxes.
    expect(text.replaceAll("\n", "")).not.toMatch(/[\p{Co}\p{Cn}\p{Cc}]/u)
  })

  test("is found by a search, also as a phrase", async () => {
    await open("text")
    // What the browser's own search does.
    const find = (text: string) => {
      getSelection()!.removeAllRanges()
      const page = window as unknown as { find(text: string): boolean }
      return page.find(text)
    }
    for (const phrase of [
      "difficult",
      "unremarkable village",
      "offers efficient",
    ]) {
      expect(find(phrase), phrase).toBe(true)
      expect(getSelection()!.toString()).toBe(phrase)
    }
    expect(find("not in the text")).toBe(false)
  })
})

describe("an edit", () => {
  /** Whether a page was without a drawing at any time. */
  function watch(page: number) {
    let wasEmpty = false
    const watcher = new MutationObserver(() => {
      wasEmpty ||= !sheet(page)?.querySelector("canvas")
    })
    watcher.observe(box, { childList: true, subtree: true })
    return () => {
      watcher.disconnect()
      return wasEmpty
    }
  }

  test("changes the text in its place", async () => {
    const { edit } = await open("article")
    const before = textOn(0)
    const old = "Key properties observed in this example:"
    expect(before).toContain(old)
    const stop = watch(0)
    preview.show(edit!)
    await drawn(0, /The most important key properties/)
    expect(textOn(0)).toBe(
      before.replace("Key properties", "The most important key properties")
    )
    expect(stop()).toBe(false)
  })

  test("changes a paragraph on a page of the PDF", async () => {
    const { edit } = await open("mixed")
    preview.goToPage(1)
    const text = () => sheet(1)?.textContent ?? ""
    await expect.poll(text).toContain("this paragraph above it can change")
    const { scrollTop } = box.querySelector(".preview-pages")!
    const stop = watch(1)
    preview.show(edit!)
    await expect.poll(text).toContain("this paragraph above has changed")
    expect(text()).not.toContain("can change")
    expect(text()).toContain("This paragraph is below the picture.")
    expect(stop()).toBe(false)
    expect(box.querySelector(".preview-pages")!.scrollTop).toBe(scrollTop)
  })

  test("can change where a page comes from, without a jump", async () => {
    const { start, pdf } = await open("mixed")
    preview.goToPage(2)
    await drawn(2, /The third page has only text/)
    const scroller = box.querySelector(".preview-pages")!
    scroller.scrollTop -= 100
    await new Promise(requestAnimationFrame)
    const { scrollTop } = scroller
    const stop = watch(2)
    const isFromPdf = () =>
      sheet(2).querySelector(".preview-text") !== null && rowsOn(2).length === 0

    const third = start.pages[2]!
    const change = { ...start, fonts: [], images: [], full: false }
    preview.show({
      ...change,
      pdf: pdf.slice(),
      pages: [
        {
          ...third,
          version: 100,
          pdf: { page: 2, covered: [] },
          parts: [],
        },
      ],
    })
    await expect.poll(isFromPdf).toBe(true)
    expect(sheet(2).textContent).toContain("The third page has only text")
    preview.show({
      ...change,
      pdf: undefined,
      pages: [{ ...third, version: 101 }],
    })
    await drawn(2, /The third page has only text/)
    expect(stop()).toBe(false)
    expect(scroller.scrollTop).toBe(scrollTop)
    expect(onNeedFull).not.toHaveBeenCalled()
  })
})

describe("jumps", () => {
  const jumpsOf = (
    { start, units, files, edited }: Sample,
    changed: Extract<Preview, { kind: "drawn-pages" }>["pages"] = []
  ) => {
    const texts = new Map(start.fonts.map(({ key, text }) => [key, text]))
    const pages = start.pages.map(
      (page) => changed.find((it) => it.page === page.page) ?? page
    )
    return new Jumps({
      units: new Map(units.map(({ id, ...unit }) => [id, unit])),
      text: (path) => files[path],
      pages: pages.map(({ parts }) => ({
        parts: parts.map((part) =>
          part.rows ? { ...part, unit: edited } : part
        ),
      })),
      texts: (key) => texts.get(key) ?? {},
    })
  }
  const middleOf = ({ page, x, y, width, height }: PageBox) => ({
    page,
    x: x + width / 2,
    y: y + height / 2,
  })
  /** Clicks there, and returns what the viewer says about it. */
  async function click(place: PageLocation, width: number) {
    preview.showLocation({ ...place, width: 0, height: 0 })
    const page = sheet(place.page).getBoundingClientRect()
    const scale = page.width / width
    const at = {
      clientX: page.left + place.x * scale,
      clientY: page.top + place.y * scale,
      bubbles: true,
      button: 0,
      pointerId: 1,
      isPrimary: true,
    }
    const target = document.elementFromPoint(at.clientX, at.clientY)!
    const count = clicks.length
    target.dispatchEvent(new PointerEvent("pointerdown", at))
    target.dispatchEvent(new MouseEvent("mousedown", at))
    target.dispatchEvent(new PointerEvent("pointerup", at))
    target.dispatchEvent(new MouseEvent("mouseup", at))
    target.dispatchEvent(new MouseEvent("click", { ...at, detail: 1 }))
    await expect.poll(() => clicks.length).toBe(count + 1)
    return clicks.at(-1)!
  }

  test.each([
    ["article", "main.tex", ["short sample", "partial sum of", "Convergence"]],
    ["text", "text.tex", ["leaves the", "affluent", "bridges", "typographer"]],
    ["multi-file", "chapters/details.tex", ["Nested content"]],
  ])("lead from %s to its source and back", async (name, path, phrases) => {
    const sample = await open(name)
    const jumps = jumpsOf(sample)
    const file = path as keyof typeof sample.files
    const lines = sample.files[file]!.split("\n")
    for (const phrase of phrases) {
      const line = lines.findIndex((text) => text.includes(phrase)) + 1
      const column = lines[line - 1]!.indexOf(phrase) + 1
      const [place] = jumps.sourceToPage({ path: file, line, column })
      expect(place, phrase).toBeDefined()
      const { width } = sample.start.pages[place!.page]!
      const clicked = await click(middleOf(place!), width)
      const found = jumps.pageToSource(clicked)
      expect(found, phrase).toMatchObject({ path, line })
    }
  })

  test("show the place of a word that is drawn", async () => {
    const sample = await open("text")
    const path = "text.tex" as keyof typeof sample.files
    const line =
      sample.files[path]!.split("\n").findIndex((text) =>
        text.includes("The second bridge")
      ) + 1
    const [place] = jumpsOf(sample).sourceToPage({ path, line })
    preview.showLocation(place!)
    const mark = sheet(0).querySelector(".preview-mark")!
    const { left, right, top } = mark.getBoundingClientRect()
    const row = rowsOn(0).find((row) =>
      row.textContent.includes("The second bridge")
    )!
    const spans = [...row.querySelectorAll("span")]
    const words = spans.find((span) => span.textContent.startsWith("The"))!
    const start = words.getBoundingClientRect()
    expect(Math.abs(left - start.left)).toBeLessThan(8)
    expect(right).toBeGreaterThan(start.right + 50)
    expect(Math.abs(top - start.top)).toBeLessThan(8)
  })

  test("know where an edited paragraph is", async () => {
    const sample = await open("article")
    preview.show(sample.edit!)
    await drawn(0, /The most important key/)
    const jumps = jumpsOf(sample, sample.edit!.pages)
    const path = "main.tex" as keyof typeof sample.files
    const lines = sample.files[path]!.split("\n")
    const line = lines.findIndex((text) => text.includes("important")) + 1
    const column = lines[line - 1]!.indexOf("important") + 1
    const [place] = jumps.sourceToPage({ path, line, column })
    const { page, x, y } = middleOf(place!)
    expect(jumps.pageToSource({ page, x, y })).toMatchObject({ path, line })
  })
})

test("the state tells whether all pages are there", async () => {
  const { start } = await fetchSample("article")
  const isComplete = () => preview.getState().complete
  preview.show({ ...start, complete: false })
  await expect.poll(isComplete).toBe(false)
  preview.show(start)
  await expect.poll(isComplete).toBe(true)
})

describe("data that is broken", () => {
  test("a font that the browser refuses leaves its text out", async () => {
    const { start } = await fetchSample("article")
    const [first, ...fonts] = start.fonts
    const broken = { ...first!, data: new Uint8Array(100) }
    preview.show({ ...start, fonts: [broken, ...fonts] })
    await expect.poll(() => rowsOn(0).length).toBeGreaterThan(0)
    expect(preview.getState()).toMatchObject({
      incomplete: true,
      failed: false,
    })
  })

  test.each([
    ["has only a header", (data: Uint8Array) => data.slice(0, 33)],
    [
      "is too large to be decoded",
      (data: Uint8Array) => {
        const large = data.slice()
        new DataView(large.buffer).setUint32(16, 2 ** 20)
        return large
      },
    ],
    ["was not sent", () => null],
  ])(
    "a picture that %s is reported, until it can be shown",
    async (_, make) => {
      const { start } = await fetchSample("images")
      const images = start.images.flatMap((image) => {
        if (image.type !== "png") return [image]
        const data = make(image.data)
        return data ? [{ ...image, data }] : []
      })
      expect(start.images.some(({ type }) => type === "png")).toBe(true)
      const isIncomplete = () => preview.getState().incomplete
      preview.show({ ...start, images })
      await expect.poll(isIncomplete).toBe(true)
      await expect.poll(() => rowsOn(0).length).toBeGreaterThan(0)
      preview.show(start)
      await expect.poll(isIncomplete).toBe(false)
      await expect.poll(() => rowsOn(0).length).toBeGreaterThan(0)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(isIncomplete()).toBe(false)
    }
  )

  test("a page that cannot be read says so, until it can", async () => {
    const { start } = await fetchSample("article")
    const pages = start.pages.map((page) => ({
      ...page,
      version: 50,
      parts: page.parts.map((part) => ({ ...part, list: new Uint8Array(9) })),
    }))
    preview.show({ ...start, pages })
    const message = "This page could not be drawn."
    await expect.poll(() => sheet(0)?.textContent).toContain(message)
    preview.show(start)
    await drawn(0, /Key properties/)
    expect(sheet(0).textContent).not.toContain(message)
  })

  test("text of glyphs never becomes HTML", async () => {
    const { start } = await fetchSample("math")
    const evil = `<img src=x onerror="hacked=1">`
    const fonts = start.fonts.map((font) => ({
      ...font,
      text: Object.fromEntries(
        Object.keys(font.text).map((glyph) => [glyph, evil])
      ),
    }))
    preview.show({ ...start, fonts })
    await expect.poll(() => rowsOn(0).length).toBeGreaterThan(0)
    expect(textOn(0)).toContain("<img src=x")
    expect(box.querySelector("img")).toBeNull()
  })
})
