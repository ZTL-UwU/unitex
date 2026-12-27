import { projectPath, type ContentHash } from "@unitex/project-model"
import { describe, expect, vi } from "vitest"

import type { LayoutEvent } from "../src/core.ts"
import { Pages } from "../src/pages.ts"
import {
  article,
  binary,
  createDriver,
  lettersOf,
  projectOf,
  Workbench,
  write,
  type DrawnPages,
} from "./setup.ts"
import { done, lastPage, test } from "./session.ts"

const bytesOf = (text: string) => new TextEncoder().encode(text)
/** For a preamble: the runs take so many seconds longer, but not the paragraphs. */
const slowly = (seconds: number) =>
  `\\AtEndDocument{\\directlua{start = os.clock()}\\loop\\ifnum\\directlua{tex.print(os.clock() - start < ${seconds} and 1 or 0)}=1 \\repeat}`
/**
 * Compiles an edit, and cancels at the first preview, or after `ms` if given.
 * Returns the previews until then.
 */
async function compileAndStop(
  { session }: Workbench,
  files: Record<string, string>,
  ms?: number
) {
  session.update(write(files))
  if (ms) setTimeout(() => session.cancel(), ms)
  const previews: DrawnPages[] = []
  for await (const event of session.compile({ revision: 100 })) {
    if (event.type !== "preview") continue
    previews.push(event.output as DrawnPages)
    if (!ms) session.cancel()
  }
  return previews
}
const filler = "Some words that fill a line, and then another one. ".repeat(8)

describe("opening a long document", () => {
  const pages = (count: number, word = "Page") =>
    Array.from({ length: count }, (_, i) => `${word} ${i + 1}.`).join(
      "\\newpage\n"
    )

  test.concurrent(
    "shows the first pages before the layout replaces them",
    async ({ open }) => {
      const bench = await open({ "main.tex": article(pages(12), slowly(0.3)) })
      const { last, previews } = await bench.compile()
      expect(last).toEqual(done(true))
      const [first, layout] = previews
      expect(first).toMatchObject({ full: true, complete: false, pageCount: 3 })
      expect(layout).toMatchObject({ full: true, pageCount: 12 })
      expect(first!.pages.map(({ parts }) => parts)).toEqual(
        layout!.pages.map(({ parts }) => parts)
      )
      expect(previews.at(-1)?.complete).toBe(true)
    }
  )

  test.concurrent(
    "leaves a viewer alone that shows pages already",
    async ({ open }) => {
      const bench = await open({ "main.tex": article(pages(12), slowly(0.3)) })
      const viewport = { first: 7, last: 8 }
      const { previews } = await bench.compile({}, { viewport })
      expect(previews.map(({ pageCount }) => pageCount)).not.toContain(3)
      expect(previews[0]!.pages.map(({ page }) => page)).toEqual([7, 8])
    }
  )

  test.concurrent(
    "replaces the first pages of a text that was edited meanwhile",
    async ({ open }) => {
      const bench = await open({
        "main.tex": article(pages(8, "Old"), slowly(0.3)),
      })
      const [first] = await compileAndStop(bench, {})
      expect(first).toMatchObject({ full: true, complete: false, pageCount: 3 })
      expect(lettersOf(first!.pages[0]!)).toContain("Old")
      const { last, previews } = await bench.compile({
        "main.tex": article("New.", slowly(0.3)),
      })
      expect(last).toEqual(done(true))
      expect(previews.at(-1)).toMatchObject({ complete: true, pageCount: 1 })
      expect(lettersOf(lastPage(previews))).toContain("New")
    }
  )

  test.concurrent(
    "goes on soon if an edit repairs an endless loop after them",
    async ({ open }) => {
      const text = (end: string) => article(`${pages(6)}\\newpage\n${end}`)
      const bench = await open(
        { "main.tex": text("\\loop\\iftrue\\repeat") },
        { timeoutMs: 180_000 }
      )
      const [first] = await compileAndStop(bench, {})
      expect(first).toMatchObject({ complete: false, pageCount: 3 })
      const start = performance.now()
      const { last } = await bench.compile({ "main.tex": text("Fixed.") })
      expect(last).toEqual(done(true))
      expect(performance.now() - start).toBeLessThan(25_000)
    }
  )

  test.concurrent(
    "is not misled by files that the document writes",
    async ({ open }) => {
      const files = ["\\jobname.json", "own.rtex.json", "own.rtex-page4.bin"]
      const lua = files
        .map((file) => `io.open('${file}', 'w'):close()`)
        .join(" ")
      const main = "paper.rtex.tex"
      const body = `\\directlua{${lua}}${pages(8)}`
      const bench = await open({ [main]: article(body, slowly(0.3)) }, { main })
      const { last, previews } = await bench.compile()
      expect(last).toEqual(done(true))
      expect(previews[0]).toMatchObject({ complete: false, pageCount: 3 })
      expect(previews.at(-1)).toMatchObject({ complete: true, pageCount: 8 })
    }
  )

  test.concurrent(
    "says what went wrong if the rest cannot be typeset",
    async ({ open }) => {
      const body = pages(8)
      const work =
        "\\directlua{local t = os.clock() while os.clock() - t < 0.3 do end}"
      const broken = article(`${body}${work}\\input{nowhere}`)
      const bench = await open({ "main.tex": broken })
      const { last, previews, messages } = await bench.compile()
      expect(last).toEqual(done(false))
      expect(previews).toHaveLength(1)
      expect(previews[0]).toMatchObject({ complete: false, pageCount: 3 })
      expect(messages.join()).toContain("nowhere")

      const again = await bench.compile({ "main.tex": article(body) })
      expect(again.last).toEqual(done(true))
      expect(again.previews[0]!.full).toBe(true)
      expect(again.previews.at(-1)).toMatchObject({
        complete: true,
        pageCount: 8,
      })
    }
  )
})

describe("opening a short document", () => {
  test.concurrent(
    "shows its pages before the run has ended",
    async ({ open }) => {
      const body = "One.\n\\newpage\nTwo."
      const bench = await open({
        "main.tex": article(
          body,
          "\\AddToHook{enddocument/end}{\\loop\\iftrue\\repeat}"
        ),
      })
      const [first] = await compileAndStop(bench, {})
      expect(first).toMatchObject({ full: true, complete: false, pageCount: 2 })
      expect(first!.pages.map(lettersOf)).toEqual(["One.", "Two."])
      const { last, previews } = await bench.compile({
        "main.tex": article(body),
      })
      expect(last).toEqual(done(true))
      expect(previews[0]).toMatchObject({ full: true, pageCount: 2 })
      expect(previews.at(-1)).toMatchObject({ complete: true, pageCount: 2 })
    }
  )

  test.concurrent(
    "shows a single page before the layout replaces it",
    async ({ open }) => {
      const bench = await open({ "main.tex": article("Text") })
      const { last, previews } = await bench.compile()
      expect(last).toEqual(done(true))
      const full = previews.filter(({ full }) => full)
      expect(full).toHaveLength(2)
      expect(full[0]).toMatchObject({ complete: false, pageCount: 1 })
      expect(full[0]!.pages.map(({ parts }) => parts)).toEqual(
        full[1]!.pages.map(({ parts }) => parts)
      )
      expect(previews.at(-1)?.complete).toBe(true)
    }
  )

  test.concurrent(
    "typesets an edit alone that comes right after them",
    async ({ open }) => {
      const main = (word: string) => article(`One ${word} three.`)
      const bench = await open({ "main.tex": main("two") })
      await compileAndStop(bench, {})
      const start = performance.now()
      bench.session.update(write({ "main.tex": main("zwei") }))
      let edited: DrawnPages["pages"][number] | undefined
      for await (const event of bench.session.compile({ revision: 101 })) {
        if (event.type !== "preview") continue
        edited ??= (event.output as DrawnPages).pages.find((page) =>
          lettersOf(page).includes("zwei")
        )
        if (edited) bench.session.cancel()
      }
      // The layout can take longer than an edit waits, if the computer is busy.
      if (performance.now() - start > 1000) return
      // The other part is from the run before the edit.
      expect(edited!.parts).toHaveLength(2)
    }
  )

  test.concurrent("shows none that ends without a PDF", async ({ open }) => {
    const main = article("One.\n\\newpage\n\\input{nowhere}")
    const bench = await open({ "main.tex": main })
    const { last, previews } = await bench.compile()
    expect(last).toEqual(done(false))
    expect(previews).toEqual([])
  })

  test.concurrent(
    "reads the preamble for the pages and for typing at the same time",
    async ({ open }) => {
      // Files in this folder go to the other worker with each run that starts.
      const file = "/var/lib/texmf/live"
      const preamble = [
        "\\directlua{isLive = not status.output_directory:find('/bg/')",
        `local f = io.open('${file}') hasWaited = f if f then f:close() end}`,
        "\\directlua{start = os.clock()}",
        "\\loop\\ifnum\\directlua{tex.print(os.clock() - start < 1 and 1 or 0)}=1 \\repeat",
        `\\directlua{if isLive then local f = io.open('${file}', 'a') f:write('x') f:close() end}`,
        "\\newcommand{\\waited}{\\directlua{tex.sprint(hasWaited and 'after' or 'beside')}}",
        `\\newcommand{\\reads}{\\directlua{local f = io.open('${file}') tex.sprint(string.len(f:read('*a'))) f:close()}}`,
      ].join("\n")
      const bench = await open({ "main.tex": article("\\waited", preamble) })
      const { previews } = await bench.compile()
      expect(lettersOf(lastPage(previews))).toContain("beside")
      // The engine that got ready meanwhile is the one that is used.
      const next = await bench.compile({
        "main.tex": article("Text\n\\newpage\nReads:\\reads", preamble),
      })
      expect(lettersOf(lastPage(next.previews))).toContain("Reads:1")
    }
  )
})

describe("typing after a bad start", () => {
  const isLive = ({ previews }: { previews: DrawnPages[] }, word: string) =>
    previews.some(
      ({ full, pages }) =>
        !full &&
        pages.some(
          (page) => page.parts.length === 2 && lettersOf(page).includes(word)
        )
    )

  test.concurrent("a document without a PDF", async ({ open }) => {
    const bench = await open({ "main.tex": article("One\\input{nowhere}") })
    expect((await bench.compile()).last).toEqual(done(false))
    await bench.compile({ "main.tex": article("One two.") })
    const typed = await bench.compile({ "main.tex": article("One zwei.") })
    expect(isLive(typed, "zwei")).toBe(true)
  })

  test.concurrent("a preamble edited before the layout", async ({ open }) => {
    const main = (word: string, end: string) =>
      article(
        `One \\word{} ${end}.${"\n\\newpage\nMore.".repeat(4)}`,
        `\\newcommand{\\word}{${word}}${slowly(0.5)}`
      )
    const bench = await open({ "main.tex": main("old", "a") })
    await compileAndStop(bench, {})
    await bench.compile({ "main.tex": main("new", "a") })
    const typed = await bench.compile({ "main.tex": main("new", "zwei") })
    expect(isLive(typed, "newzwei")).toBe(true)
  })
})

describe("typing", () => {
  test.concurrent(
    "shows the change before the document is typeset again",
    async ({ open }) => {
      const body = (word: string) =>
        article(`One ${word} three.\n\n${filler}\n\\newpage\nLast page.`)
      const bench = await open({ "main.tex": body("two") })
      await bench.compile()
      const { previews, last } = await bench.compile({
        "main.tex": body("zwei"),
      })
      expect(last).toEqual(done(true))
      const first = previews[0]!
      expect(first).toMatchObject({ full: false, pageCount: 2 })
      expect(first.pages.map(({ page }) => page)).toEqual([0])
      expect(lettersOf(first.pages[0]!)).toContain("zwei")
      expect(lettersOf(first.pages[0]!)).not.toContain("two")
      // After a new run, nothing lies over the page any more.
      const next = await bench.compile({
        "main.tex": body("zwei").replace("Last", "Last\n\n\\newpage\n"),
      })
      const page = next.previews
        .flatMap(({ pages }) => pages)
        .findLast(({ page }) => page === 0)!
      expect(lettersOf(page)).toContain("zwei")
      expect(page.parts).toHaveLength(1)
    }
  )

  test.concurrent(
    "leaves nothing of it when the document starts again",
    async ({ open }) => {
      const main = (word: string) =>
        article(`One ${word} three.`, `\\usepackage{own}${slowly(1.5)}`)
      const bench = await open({ "main.tex": main("a"), "own.sty": "" })
      await bench.compile()
      await bench.compile({ "main.tex": main("bb") })
      await bench.compile({ "main.tex": main("ccc") })
      // This one is only typeset on its own.
      await compileAndStop(bench, { "main.tex": main("zwei") })
      const { last, previews } = await bench.compile({
        "own.sty": "\\newcommand{\\own}{}",
        "main.tex": main("drei"),
      })
      expect(last).toEqual(done(true))
      const letters = lettersOf(lastPage(previews))
      expect(letters).toContain("drei")
      expect(letters).not.toContain("zwei")
    }
  )

  test.concurrent("follows edits that change the pages", async ({ open }) => {
    const bench = await open({ "main.tex": article("A") })
    await bench.compile()
    const pages = Array.from({ length: 4 }, (_, i) => `Page ${i}\n\\newpage`)
    const more = await bench.compile({ "main.tex": article(pages.join("\n")) })
    expect(more.previews.at(-1)).toMatchObject({ complete: true, pageCount: 4 })
    const less = await bench.compile({ "main.tex": article("A") })
    expect(less.previews.at(-1)).toMatchObject({ complete: true, pageCount: 1 })
  })

  test.concurrent("takes a new preamble", async ({ open }) => {
    const bench = await open({ "main.tex": article("Text", "") })
    await bench.compile()
    const { previews, last } = await bench.compile({
      "main.tex": article("Text", "\\usepackage[a5paper]{geometry}"),
    })
    expect(last).toEqual(done(true))
    const page = previews.flatMap(({ pages }) => pages).at(-1)!
    expect(page.width).toBeCloseTo((148 / 25.4) * 72, 0)
  })
})

describe("files", () => {
  test.concurrent("can come, change and go", async ({ open }) => {
    const main = article("Before \\input{part} after")
    const bench = await open({ "main.tex": main })
    const without = await bench.compile()
    expect(without.last).toEqual(done(false))
    expect(without.messages.join()).toMatch(/main.tex:4 .*part/)
    const added = await bench.compile({ "part.tex": "first" })
    expect(added.last).toEqual(done(true))
    const changed = await bench.compile({ "part.tex": "second" })
    const pages = changed.previews.flatMap(({ pages }) => pages)
    expect(lettersOf(pages.at(-1)!)).toContain("second")
    const gone = await bench.compile({ "part.tex": null })
    expect(gone.last).toEqual(done(false))
  })

  test.concurrent("can be included from folders", async ({ open }) => {
    const main = (names: string[]) =>
      article(names.map((name) => `\\include{${name}}`).join(""))
    const bench = await open({
      "main.tex": main(["parts/one"]),
      "parts/one.tex": "One.",
    })
    const { last, previews } = await bench.compile()
    expect(last).toEqual(done(true))
    expect(lettersOf(lastPage(previews))).toBe("One.")
    const more = await bench.compile({
      "main.tex": main(["parts/one", "new/more/two"]),
      "new/more/two.tex": "Two.",
    })
    expect(more.last).toEqual(done(true))
    expect(lettersOf(lastPage(more.previews))).toContain("Two.")
  })

  test.concurrent(
    "a package of the project is read again",
    async ({ open }) => {
      const style = (word: string) => `\\newcommand{\\word}{${word}}`
      const bench = await open({
        "main.tex": article("A \\word{} here", "\\usepackage{own}"),
        "own.sty": style("first"),
      })
      await bench.compile()
      const { previews } = await bench.compile({ "own.sty": style("second") })
      const pages = previews.flatMap(({ pages }) => pages)
      expect(lettersOf(pages.at(-1)!)).toContain("second")
    }
  )

  test.concurrent(
    "without a main file, it says so and waits for one",
    async ({ open }) => {
      const bench = await open({ "other.tex": "text" })
      const { last, messages } = await bench.compile()
      expect(last).toEqual(done(false))
      expect(messages).toEqual([expect.stringContaining("main.tex")])
      const { data } = await bench.session.export("pdf")
      expect(data).toBeNull()
      const after = await bench.compile({ "main.tex": article("Text") })
      expect(after.last).toEqual(done(true))
    }
  )
})

async function png(color: string, width = 4, height = 2) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext("2d")!
  context.fillStyle = color
  context.fillRect(0, 0, width, height)
  const blob = await canvas.convertToBlob()
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return { ...binary(bytes), bytes, hash: color as ContentHash }
}

describe("what the lists do not show", () => {
  test.concurrent(
    "keeps shell escape warnings from other packages and errors for EPS files",
    async ({ open }) => {
      const graphicx = "\\usepackage{graphicx}"
      const bench = await open({
        "main.tex": article(
          "\\PackageWarningNoLine{other}{Shell escape feature is not enabled}Text",
          graphicx
        ),
        "figure.eps": binary(
          bytesOf(
            "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 10 10\nshowpage\n"
          )
        ),
      })
      const first = await bench.compile()
      expect(first.last).toEqual(done(true))
      expect(first.messages.join()).toContain(
        "Package other Warning: Shell escape feature is not enabled"
      )
      expect(first.messages.join()).not.toContain("Package epstopdf Warning")
      const eps = await bench.compile({
        "main.tex": article("\\includegraphics{figure.eps}", graphicx),
      })
      expect(eps.last).toEqual(done(false))
      expect(eps.messages.join()).toContain("figure")
    }
  )

  test.concurrent(
    "sends the PNG beside the page and replaces it with one of the same size",
    async ({ open }) => {
      const main = article(
        "\\includegraphics{dot.png}",
        "\\usepackage{graphicx}"
      )
      const [red, blue] = [await png("red"), await png("blue")]
      const bench = await open({ "main.tex": main, "dot.png": red })
      const initial = await bench.compile()
      expect(initial.last).toEqual(done(true))
      const [first] = initial.previews
      expect(first!.images).toMatchObject([{ type: "png", data: red.bytes }])
      expect(first!.pages[0]!.parts[0]!.images).toHaveLength(1)
      expect(first!.pdf).toBeUndefined()

      const { last, previews } = await bench.compile({ "dot.png": blue })
      expect(last).toEqual(done(true))
      const images = previews.flatMap(({ images }) => images)
      expect(images.map(({ data }) => data)).toEqual([blue.bytes])
      expect(lastPage(previews).parts[0]!.images[0]!.id).toBe(images[0]!.id)
    }
  )

  test.concurrent("an image that is gone is missed", async ({ open }) => {
    const main = article("\\includegraphics{dot.png}", "\\usepackage{graphicx}")
    const bench = await open({ "main.tex": main, "dot.png": await png("red") })
    expect((await bench.compile()).last).toEqual(done(true))
    const { last, messages } = await bench.compile({ "dot.png": null })
    expect(last).toEqual(done(false))
    expect(messages.join()).toContain("dot.png")
    const back = await bench.compile({ "dot.png": await png("blue") })
    expect(back.last).toEqual(done(true))
  })

  test.concurrent(
    "a page needs the PDF only while something is missing",
    async ({ open }) => {
      const main = article(
        "\\pagestyle{empty}\\includegraphics{dot.png}",
        "\\usepackage{graphicx}"
      )
      const red = await png("red")
      const bench = await open({ "main.tex": main, "dot.png": red })
      const { list } = lastPage((await bench.compile()).previews).parts[0]!
      let isThere = false
      const pages = new Pages({
        // Every PDF is another one.
        read: (path) => (path.endsWith("png") ? red.bytes : bytesOf(path)),
        find: (path) => (isThere ? { path, stamp: 1 } : null),
        search: () => null,
      })
      const layout = async (version: number, isChanged: boolean) => {
        const event = {
          pages_changed: isChanged ? [{ page: 1 }] : [],
          pages_total: 1,
          placements: [],
        } as unknown as LayoutEvent
        pages.layout(event, [list], null, `${version}.pdf`, version)
        return pages.next(undefined, true)
      }
      expect(await pages.opening([list])).toBeNull()
      expect(await pages.opening([bytesOf("broken")])).toBeNull()
      expect(pages.count).toBe(0)
      const without = await layout(1, true)
      expect(without!.pages[0]!.pdf).not.toBeNull()
      isThere = true
      const next = await layout(2, false)
      expect(next!.pages[0]!.pdf).toBeNull()
      expect(next!.images).toHaveLength(1)
    }
  )

  test.concurrent(
    "a font that comes after the first pages is found",
    async ({ open }) => {
      const bench = await open({ "main.tex": article("Text") })
      const { list } = lastPage((await bench.compile()).previews).parts[0]!
      const read = vi.fn((_: string) => null)
      const find = (path: string) => ({ path, stamp: 1 })
      const pages = new Pages({ read, find, search: (name) => name })
      expect(await pages.opening([list])).toBeNull()
      const [missing] = read.mock.calls[0]!
      const event = {
        pages_changed: [{ page: 1 }],
        pages_total: 1,
        placements: [],
      } as unknown as LayoutEvent
      pages.layout(event, [list], null, "1.pdf", 1)
      read.mockClear()
      await pages.next(undefined, true)
      expect(read).toHaveBeenCalledWith(missing)
    }
  )

  test.concurrent(
    "a file that changes during a run is in the next one",
    async ({ open }) => {
      const main = (word: string) =>
        article(
          `${word}\n\n\\directlua{local f = io.open("data.csv") tex.print(f:read("*a")) f:close()}`,
          slowly(2)
        )
      const bench = await open({ "main.tex": main("One"), "data.csv": "old" })
      await bench.compile()
      // This run goes on for a while, and has the old file.
      await compileAndStop(bench, { "main.tex": main("Two\\\\Three") }, 1200)
      const { last, previews } = await bench.compile({ "data.csv": "fresh" })
      expect(last).toEqual(done(true))
      expect(lettersOf(lastPage(previews))).toContain("fresh")
    }
  )

  test.concurrent("a drawing comes from the PDF", async ({ open }) => {
    const drawing =
      "\\begin{tikzpicture}\\draw (0,0) circle (1);\\end{tikzpicture}"
    const bench = await open({
      "main.tex": article(`${drawing}\n\\newpage\nText`, "\\usepackage{tikz}"),
    })
    const { previews, last } = await bench.compile()
    expect(last).toEqual(done(true))
    const pages = previews.flatMap(({ pages }) => pages)
    expect(pages.map(({ pdf }) => pdf)).toMatchObject([{ page: 0 }, null])
    expect(previews.some(({ pdf }) => pdf !== undefined)).toBe(true)
  })

  test.concurrent("links lead to pages and to the web", async ({ open }) => {
    const body =
      "\\section{A}\\label{a}\n\\url{https://example.org/x}\n\\newpage\nSee \\ref{a}."
    const bench = await open({
      "main.tex": article(body, "\\usepackage{hyperref}"),
    })
    const { previews, last } = await bench.compile()
    expect(last).toEqual(done(true))
    const pages = new Map(
      previews.flatMap(({ pages }) => pages).map((page) => [page.page, page])
    )
    expect(JSON.stringify(pages.get(0)!.links)).toContain(
      "https://example.org/x"
    )
    const names = JSON.stringify(pages.get(1)!.links)
    const [target] = pages.get(0)!.destinations
    expect(names).toContain(target!.name)
  })
})

test.concurrent(
  "jumps to paragraphs that no blank line divides",
  async ({ open }) => {
    const body = "One page.\n\\newpage\nAnother page.\n\\newpage\nLast page."
    const bench = await open({ "main.tex": article(body) })
    await bench.compile()
    const path = projectPath("main.tex")
    for (const [line, page] of [
      [4, 0],
      [6, 1],
      [8, 2],
    ] as const) {
      const [box] = await bench.session.sourceToPage!({
        path,
        line,
      })
      expect(box).toMatchObject({ page })
      const at = { page, x: box!.x + 2, y: box!.y + 2 }
      expect(await bench.session.pageToSource!(at)).toMatchObject({
        path,
        line,
      })
    }
  }
)

test.concurrent(
  "the engine cannot run commands or read other files",
  async ({ open }) => {
    const lua = [
      "local r = {}",
      "local function try(n, f) local ok, v = pcall(f) r[\\string#r + 1] = n .. '=' .. tostring(ok and v) end",
      "try('execute', function() return os.execute('true') end)",
      "try('popen', function() return io.popen('true') end)",
      "try('passwd', function() return io.open('/etc/passwd') end)",
      "try('proc', function() return io.open('/proc/self/environ') end)",
      "texio.write_nl('RESULT ' .. table.concat(r, ' '))",
    ].join(" ")
    const bench = await open({ "main.tex": article(`\\directlua{${lua}}Text`) })
    const { events } = await bench.compile()
    const log = events.find((event) => event.type === "log")
    expect(log?.text.replaceAll(/\s+/g, " ")).toContain(
      "RESULT execute=nil popen=nil passwd=nil proc=nil"
    )
  }
)

test.concurrent("a compile after an export ends", async ({ open }) => {
  const bench = await open({ "main.tex": article("Text") })
  await bench.compile()
  const { data } = await bench.session.export("pdf")
  expect(data).not.toBeNull()
  const { last } = await bench.compile()
  expect(last).toEqual(done(true))
})

describe("the driver", () => {
  test("leaves nothing in the browser's storage", async () => {
    const root = await navigator.storage.getDirectory()
    const names = async () => {
      const folder = await root.getDirectoryHandle("unitex-rtex", {
        create: true,
      })
      const list: string[] = []
      for await (const name of folder.keys()) list.push(name)
      return list
    }
    const before = await names()
    const bench = await Workbench.open({ "main.tex": article("Text") })
    await bench.compile()
    expect((await names()).length).toBe(before.length + 1)
    await bench.session.close()
    expect(await names()).toEqual(before)
  })

  test("says that the server has no TeX Live files", async () => {
    const { createRtexDriver } = await import("../src/index.ts")
    const driver = createRtexDriver({ texliveUrl: "/nothing-here/" })
    const missing = [{ kind: "toolchain", name: "TeX Live" }]
    expect(await driver.probe()).toMatchObject({ missing })
    const options = { shellEscape: false, clean: true, timeoutMs: 10_000 }
    await expect(
      driver.open(projectOf({ "main.tex": article("Text") }), options)
    ).rejects.toMatchObject({ data: { reason: "missing", missing } })
  })

  test("closes while it opens", async () => {
    const session = await createDriver().open(
      projectOf({ "main.tex": article("Text") }),
      { shellEscape: false, clean: true, timeoutMs: 60_000 }
    )
    await session.close()
    expect(() => session.update([])).toThrow()
  })
})

describe("files that a document makes for a while", () => {
  test.concurrent("can be read after they are deleted", async ({ open }) => {
    const lua = (open: string) =>
      `local f = ${open} f:write('hello') f:flush() os.remove('t.txt') f:seek('set', 0) texio.write_nl('GOT ' .. f:read('*a')) f:close()`
    const body = [lua("io.open('t.txt', 'w+')"), lua("io.tmpfile()")]
      .map((lua) => `\\directlua{${lua}}`)
      .join("\n\n")
    const bench = await open({ "main.tex": article(`${body}Text`) })
    const { events, last } = await bench.compile()
    expect(last).toEqual(done(true))
    const log = events.find((event) => event.type === "log")
    expect(log?.text.match(/GOT hello/g)).toHaveLength(2)
  })

  test.concurrent("are no trouble for the next run", async ({ open }) => {
    // In the preamble, so that the next run goes on from a copy after it.
    const lua = [
      "local f = io.open('t.txt', 'w') f:write('hello') f:close() os.remove('t.txt')",
      "kept = io.tmpfile() kept:write('hello')",
    ]
    for (const part of [lua[0]!, lua.join(" ")]) {
      const main = (word: string) =>
        article(`${word}\\newpage`, `\\directlua{${part}}`)
      const bench = await open({ "main.tex": main("One") })
      expect((await bench.compile()).last).toEqual(done(true))
      const { last, previews } = await bench.compile({
        "main.tex": main("Two"),
      })
      expect(last).toEqual(done(true))
      const pages = previews.flatMap(({ pages }) => pages)
      expect(lettersOf(pages.at(-1)!)).toContain("Two")
    }
  })

  test.concurrent("do not take the place of its own", async ({ open }) => {
    // They come first in the folder.
    const lua =
      "for _, n in ipairs{'a.pdf', 'a.log'} do local f = io.open(status.output_directory .. '/' .. n, 'w') f:write('nothing') f:close() end"
    const link = "\\href{https://example.org}{Words}"
    const bench = await open({
      "main.tex": article(link, `\\directlua{${lua}}\\usepackage{hyperref}`),
    })
    const { events, last, previews } = await bench.compile()
    expect(last).toEqual(done(true))
    const [first] = previews.flatMap(({ pages }) => pages).slice(-1)
    expect(first!.links.map(({ to }) => to)).toEqual([
      { url: "https://example.org" },
    ])
    const log = events.find((event) => event.type === "log")
    expect(log?.text).toContain("This is LuaHBTeX")
  })
})

describe("references", () => {
  test.concurrent("citations and indexes", async ({ open }) => {
    const bench = await open({
      "main.tex": article(
        String.raw`A \cite{key}\index{Apple}\index[more]{Banana}
\bibliographystyle{plain}\bibliography{refs}
\printindex\printindex[more]`,
        String.raw`\usepackage{imakeidx}\makeindex\makeindex[name=more]`
      ),
      "refs.bib":
        "@book{key,author={Author},title={Zebra},publisher={Press},year=2026}",
    })
    const result = await bench.compile()
    const shown = result.previews.flatMap((p) => p.pages.map(lettersOf))
    expect(result.last).toEqual(done(true))
    expect(shown.join("")).toContain("[1]")
    expect(shown.join("")).toContain("Zebra")
    expect(shown.join("")).toContain("Apple")
    expect(shown.join("")).toContain("Banana")
  })

  const db =
    "@book{entry,author={Example},title={Marble},publisher={Press},year=2026}"
  test.concurrent("biblatex with the BibTeX backend", async ({ open }) => {
    const bench = await open({
      "main.tex": article(
        "A \\cite{entry}.\\printbibliography",
        "\\usepackage[backend=bibtex]{biblatex}\\addbibresource{refs.bib}"
      ),
      "refs.bib": db,
    })
    const result = await bench.compile()
    expect(result.last).toEqual(done(true))
    expect(
      result.previews.flatMap((p) => p.pages.map(lettersOf)).join(""),
      result.messages.join("\n")
    ).toContain("Marble")
  })
  test.concurrent(
    "an included chapter cites an entry and an error names its database",
    async ({ open }) => {
      const bench = await open({
        "main.tex": article(
          "\\include{part}\\bibliographystyle{plain}\\bibliography{refs}"
        ),
        "part.tex": "A \\cite{entry}.",
        "refs.bib": db,
      })
      const result = await bench.compile()
      expect(result.last).toEqual(done(true))
      expect(
        result.previews.flatMap((p) => p.pages.map(lettersOf)).join(""),
        result.messages.join("\n")
      ).toContain("Marble")
      const broken = await bench.compile({ "refs.bib": db + "\n" + db })
      expect(broken.messages.join("\n")).toMatch(/refs.bib:2/)
    }
  )
})

test("a looping bibliography style stops without losing the session", async ({
  open,
}) => {
  const bench = await open({
    "main.tex": article(
      "A \\cite{key}.\\bibliographystyle{loop}\\bibliography{refs}"
    ),
    "refs.bib": "@book{key,title={Book}}",
    "loop.bst": `ENTRY { title } {} {}
FUNCTION {forever} { { #1 } { skip$ } while$ }
READ
EXECUTE {forever}`,
  })
  const result = await bench.compile()
  expect(result.messages.join("\n")).toContain(
    "BibTeX was stopped after 5 seconds."
  )
  expect(
    (await bench.compile({ "main.tex": article("Recovered.") })).last
  ).toEqual(done(true))
})
