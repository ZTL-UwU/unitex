// Images on drawn pages, against clean runs and against the files.
import { expect, test, vi } from "vitest"

import { cmykJpeg, type Colour, jpeg, pdf, png } from "../test/pictures.ts"
import { article, follow, open } from "../test/clean-session.ts"
import type { Bench } from "../test/node-session.ts"
import { Pages } from "./pages.ts"
import { typeOf } from "./pictures.ts"
import { sha256 } from "./sha256.ts"

// Each change also needs a clean run.
vi.setConfig({ testTimeout: 180_000 })

const [red, blue, green]: Colour[] = [
  [200, 30, 30],
  [30, 30, 200],
  [30, 160, 30],
]

const key = (data: Uint8Array) => sha256(data).slice(0, 8)
/** The images on each page, or "pdf" for one that is from the PDF. */
const shown = ({ viewer }: Bench) =>
  [...viewer.pages]
    .sort(([a], [b]) => a - b)
    .map(([, { parts, pdf }]) =>
      pdf
        ? "pdf"
        : parts[0]!.images.map(({ id }) => key(viewer.images.get(id)!.data))
    )

test("says what an image is by its content", () => {
  expect(typeOf(png(red!))).toBe("png")
  expect(typeOf(jpeg)).toBe("jpeg")
  expect(typeOf(pdf([red!]))).toBe("pdf")
  // The browser shows these in other colours than the PDF.
  expect(typeOf(cmykJpeg)).toBeNull()
  expect(typeOf(new TextEncoder().encode("GIF89a"))).toBeNull()
  expect(typeOf(new Uint8Array(0))).toBeNull()
  const large = png(red!)
  new DataView(large.buffer).setUint32(16, 2 ** 24)
  expect(typeOf(large)).toBeNull()
  new DataView(large.buffer).setUint32(16, 0)
  expect(typeOf(large)).toBeNull()
})

test("no image that is cut off is taken for a whole one", () => {
  for (const image of [png(red!), jpeg])
    for (let length = 0; length < image.length; length++)
      expect(typeOf(image.subarray(0, length))).toBeNull()
  // Any byte can be wrong, and that has to end.
  for (const image of [png(red!), jpeg])
    for (let at = 0; at < image.length; at++) {
      const broken = image.slice()
      broken[at] = 0xff
      typeOf(broken)
    }
})

test("the end of a thumbnail is not that of the image", () => {
  const head = [0xff, 0xe1, 0, jpeg.length + 2]
  const image = Uint8Array.of(
    ...jpeg.subarray(0, 2),
    ...head,
    ...jpeg,
    ...jpeg.subarray(2)
  )
  new DataView(image.buffer).setUint16(4, jpeg.length + 2)
  expect(typeOf(image)).toBe("jpeg")
  for (let length = 0; length < image.length; length++)
    expect(typeOf(image.subarray(0, length))).toBeNull()
})

const graphicx = "\\usepackage{graphicx}"
const show = (file: string, options = "") =>
  `\\includegraphics[${options}]{${file}}`

test("pages have their images, each sent once", async () => {
  const two = pdf([red!, green!])
  const bench = open({
    "main.tex": article(
      `${show("a.png")}${show("copy.png")}\\newpage
      ${show("images/b.jpg")}${show("a.png")}\\newpage
      ${show("two.pdf", "page=2")}\\newpage Text`,
      graphicx
    ),
    "a.png": png(red!),
    "copy.png": png(red!),
    "images/b.jpg": jpeg,
    "two.pdf": two,
  })
  await follow(bench)
  expect(bench.viewer.pdf).toBeNull()
  expect(shown(bench)).toEqual([
    [key(png(red!)), key(png(red!))],
    [key(jpeg), key(png(red!))],
    [key(two)],
    [],
  ])
  expect(bench.viewer.pages.get(2)!.parts[0]!.images[0]!.page).toBe(2)
  expect(bench.viewer.imagesTaken).toBe(3)
  // An export has the same images, and leaves the pages alone.
  const exported = await bench.session.export(() => false)
  expect(exported.data).not.toBeNull()
  await follow(bench, { "main.tex": article(show("copy.png"), graphicx) })
  expect(bench.viewer.imagesTaken).toBe(3)
})

test("a changed file gives only its pages a new version", async () => {
  const bench = open({
    "main.tex": article(
      `${show("a.png")}\\newpage ${show("b.png")}\\newpage Text`,
      graphicx
    ),
    "a.png": png(red!),
    "b.png": png(blue!),
  })
  await follow(bench)
  const before = [...bench.viewer.pages.values()].map((page) => page.version)
  await follow(bench, { "b.png": png(green!) })
  expect(shown(bench)).toEqual([[key(png(red!))], [key(png(green!))], []])
  const after = [...bench.viewer.pages.values()].map((page) => page.version)
  expect(after.map((version, i) => version !== before[i])).toEqual([
    false,
    true,
    false,
  ])
  // The same content under another name is no change.
  await follow(bench, {
    "main.tex": article(
      `${show("a.png")}\\newpage ${show("c.png")}\\newpage Text`,
      graphicx
    ),
    "c.png": png(green!),
    "b.png": null,
  })
  expect(shown(bench)).toEqual([[key(png(red!))], [key(png(green!))], []])
  // Another size also moves what is beside it.
  await follow(bench, { "c.png": png(green!, [80, 50]) })
  expect(shown(bench)[1]).toEqual([key(png(green!, [80, 50]))])
})

test("an image that is replaced by another type or deleted", async () => {
  const bench = open({
    "main.tex": article(`${show("a.png")}\\newpage Text`, graphicx),
    "a.png": png(red!),
  })
  await follow(bench)
  // TeX looks at the content too.
  await follow(bench, { "a.png": jpeg })
  expect(shown(bench)).toEqual([[key(jpeg)], []])
  await follow(bench, { "a.png": cmykJpeg })
  expect(shown(bench)).toEqual(["pdf", []])
  expect(bench.viewer.pdf).not.toBeNull()
  bench.change({ "a.png": null })
  await bench.compile()
  expect(bench.viewer.errors.join()).toContain("a.png")
  await follow(bench, { "a.png": png(blue!) })
  expect(shown(bench)).toEqual([[key(png(blue!))], []])
})

test("an image that the document writes comes from the PDF", async () => {
  // Lua takes no call with all of the bytes.
  const bytes = Array.from(
    pdf([red!]),
    (byte) => `f:write(string.char(${byte}))`
  )
  const code = `local f = io.open("made.pdf", "wb") ${bytes.join(" ")} f:close()`
  const bench = open({
    "main.tex": article(show("made.pdf"), graphicx + `\\directlua{${code}}`),
  })
  await follow(bench)
  expect(shown(bench)).toEqual(["pdf"])
})

test("an image that comes while the document compiles", async () => {
  const main = (word: string) =>
    article(
      `${word}\\newpage ${show("a.png")}\\newpage ${show("b.png")}\\newpage Text`,
      graphicx
    )
  const bench = open({
    "main.tex": main("One"),
    "a.png": png(red!),
    "b.png": png(red!),
  })
  await follow(bench)
  let during = 0
  for (const [i, turn] of [2, 4, 6, 8, 10].entries()) {
    const colour: Colour = [i, 100, 100]
    const image = png(colour)
    let turns = 0
    bench.change({ "main.tex": main(`Word ${i}`) })
    bench.onTurn = () => {
      if (++turns !== turn) return
      during++
      bench.change({ "a.png": image })
      if (i % 2) bench.session.cancel()
    }
    await bench.compile()
    bench.onTurn = () => {}
    // This one still has the old image, or was stopped. The next one has it.
    await follow(bench, { "a.png": image })
    expect(shown(bench)[1]).toEqual([key(image)])
  }
  expect(during).toBeGreaterThan(2)
})

test("images are found where LaTeX finds them", async () => {
  const bench = open(
    {
      "thesis/main.tex": article(
        `${show("a")}${show("b.png")}`,
        `${graphicx}\\graphicspath{{pictures/}{own/}}`
      ),
      "pictures/a.png": png(red!),
      "thesis/own/b.png": png(blue!),
    },
    "thesis/main.tex"
  )
  await follow(bench)
  expect(shown(bench)).toEqual([[key(png(red!)), key(png(blue!))]])
  await follow(bench, { "pictures/a.png": png(green!) })
  expect(shown(bench)).toEqual([[key(png(green!)), key(png(blue!))]])
})

test("an image from TeX Live", async () => {
  const bench = open({
    "main.tex": article(show("lwarp_baseline_marker"), graphicx),
  })
  await follow(bench)
  const [image] = bench.viewer.images.values()
  expect(image).toMatchObject({ type: "png", data: { length: 89 } })
})

test("a box that a class has saved, beside files with our names", async () => {
  const bench = open({
    "main.tex":
      "\\documentclass{own}\\begin{document}\\logo Text\\end{document}\n",
    "own.cls": `\\ProvidesClass{own}\\LoadClass{article}\\RequirePackage{graphicx}
      \\setbox0\\hbox{Logo ${show("a.png")}}\\immediate\\saveboxresource0
      \\edef\\logo{\\useboxresource\\the\\lastsavedboxresourceindex\\relax}`,
    "page-list.lua": 'error("not ours")',
    "a.png": png(red!),
  })
  await follow(bench)
  expect(shown(bench)).toEqual([[key(png(red!))]])
})

test("an image that is replaced while the pages behind a stop are checked", async () => {
  const kept = vi.spyOn(Pages.prototype, "keep")
  const main = (word: string) =>
    article(
      Array.from({ length: 9 }, (_, i) => `${word} ${i} ${show("a.png")}`)
        .join("\\newpage\n")
        .replace(`${word} 0`, "First")
        .replaceAll(new RegExp(`${word} (?=[3-8])`, "g"), "Same "),
      graphicx
    )
  const bench = open({ "main.tex": main("One"), "a.png": png(red!) })
  await follow(bench)
  let isReplaced = false
  bench.change({ "main.tex": main("Two") })
  bench.onTurn = () => {
    if (isReplaced || kept.mock.calls.length === 0) return
    isReplaced = true
    bench.change({ "a.png": png(green!) })
  }
  await bench.compile()
  bench.onTurn = () => {}
  expect(isReplaced).toBe(true)
  // All pages have the same one, whichever it is.
  expect(new Set(shown(bench).flat()).size).toBe(1)
  await follow(bench)
  expect(shown(bench).flat()).toEqual(Array(9).fill(key(png(green!))))
  kept.mockRestore()
})

test("pages behind a stop keep their images", async () => {
  const kept = vi.spyOn(Pages.prototype, "keep")
  const main = (word: string, last = "Text") =>
    article(
      Array.from(
        { length: 9 },
        (_, i) =>
          `Page ${i} ${i === 2 ? word : ""}${i === 8 ? last : ""} ${show(i % 2 ? "a.png" : "b.png")}`
      ).join("\\newpage\n"),
      graphicx
    )
  const bench = open({
    "main.tex": main("One"),
    "a.png": png(red!),
    "b.png": png(blue!),
  })
  await follow(bench)
  await follow(bench, { "main.tex": main("Two") })
  expect(kept).toHaveBeenCalledTimes(1)
  // With the image, the pages behind it cannot be taken from the last run.
  await follow(bench, {
    "main.tex": main("Three"),
    "a.png": png(green!),
  })
  expect(kept).toHaveBeenCalledTimes(1)
  expect(shown(bench).filter(([image]) => image !== undefined)).toHaveLength(9)
  expect(shown(bench)[7]).toEqual([key(png(green!))])
  expect(shown(bench)[8]).toEqual([key(png(blue!))])
  await follow(bench, { "main.tex": main("Four") })
  expect(kept).toHaveBeenCalledTimes(2)
  expect(shown(bench)[7]).toEqual([key(png(green!))])
  expect(bench.session.stats.differences).toBe(0)
  kept.mockRestore()
})

test("the viewer forgets images that no page shows any more", async () => {
  const large = (n: number) => png([n, n, n], [10, 10], 9 * 2 ** 20)
  const bench = open({
    "main.tex": article(
      `${show("a.png")}\\newpage ${show("b.png")}\\newpage Text`,
      graphicx
    ),
    "a.png": large(0),
    "b.png": large(1),
  })
  await follow(bench)
  let most = 0
  for (let n = 2; n < 20; n++) {
    await follow(bench, { "a.png": large(n) })
    most = Math.max(most, bench.viewer.images.size)
    expect(shown(bench)).toEqual([[key(large(n))], [key(large(1))], []])
  }
  // Two in use, and at most so many that together have 64 MB.
  expect(most).toBeLessThanOrEqual(2 + 8)
  expect(most).toBeGreaterThan(4)
})
