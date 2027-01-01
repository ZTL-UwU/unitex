import { projectPath, type ContentHash } from "@unitex/project-model"
import { describe, expect, vi } from "vitest"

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
import { createTexDriver } from "../src/index.ts"
import { texliveVersion } from "../src/pinned.ts"
import { done, lastPage, test } from "./session.ts"

const bytesOf = (text: string) => new TextEncoder().encode(text)
/** For a preamble: the runs take so many seconds longer after the last page. */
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
    "shows the first page before the run has ended",
    async ({ open }) => {
      const bench = await open({ "main.tex": article(pages(12), slowly(0.3)) })
      const { last, previews } = await bench.compile()
      expect(last).toEqual(done(true))
      const [first] = previews
      expect(first).toMatchObject({ full: true, complete: false })
      expect(first!.pageCount).toBeLessThan(12)
      expect(lettersOf(first!.pages[0]!)).toContain("Page1.")
      const shown = previews.flatMap(({ pages }) => pages)
      expect(shown.map(({ page }) => page)).toEqual([...Array(12).keys()])
      expect(previews.at(-1)).toMatchObject({ complete: true, pageCount: 12 })
    }
  )

  test.concurrent("has the pages in view first", async ({ open }) => {
    const bench = await open({ "main.tex": article(pages(30)) })
    await bench.compile()
    const viewport = { first: 7, last: 8 }
    const edited = article(pages(30, "New"))
    const { previews } = await bench.compile(
      { "main.tex": edited },
      { viewport }
    )
    expect(previews[0]!.pages.map(({ page }) => page)).toEqual([7, 8])
    const shown = previews.flatMap(({ pages }) => pages)
    expect(new Set(shown.map(({ page }) => page)).size).toBe(30)
    for (const page of shown) expect(lettersOf(page)).toContain("New")
  })

  test.concurrent(
    "replaces the first pages of a text that was edited meanwhile",
    async ({ open }) => {
      const bench = await open({
        "main.tex": article(pages(8, "Old"), slowly(0.3)),
      })
      const [first] = await compileAndStop(bench, {})
      expect(first).toMatchObject({ full: true, complete: false })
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
      expect(first).toMatchObject({ complete: false })
      const start = performance.now()
      const { last } = await bench.compile({ "main.tex": text("Fixed.") })
      expect(last).toEqual(done(true))
      expect(performance.now() - start).toBeLessThan(25_000)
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
      // TeX may drop the page that it was at.
      expect(previews.at(-1)!.pageCount).toBeGreaterThanOrEqual(7)
      expect(messages.join()).toContain("nowhere")

      const again = await bench.compile({ "main.tex": article(body) })
      expect(again.last).toEqual(done(true))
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
      const viewport = { first: 0, last: 1 }
      const shown: string[] = []
      for await (const event of bench.session.compile({
        revision: 100,
        viewport,
      })) {
        if (event.type !== "preview") continue
        const output = event.output as DrawnPages
        expect(output.complete).toBe(false)
        shown.push(...output.pages.map(lettersOf))
        if (shown.length === 2) bench.session.cancel()
      }
      expect(shown).toEqual(["One.1", "Two.2"])
      const { last, previews } = await bench.compile({
        "main.tex": article(body),
      })
      expect(last).toEqual(done(true))
      expect(previews.at(-1)).toMatchObject({ complete: true, pageCount: 2 })
    }
  )

  test.concurrent("keeps pages if the rest fails", async ({ open }) => {
    const main = article("One.\n\\newpage\n\\input{nowhere}")
    const bench = await open({ "main.tex": main })
    const { last, previews } = await bench.compile()
    expect(last).toEqual(done(false))
    expect(previews.flatMap(({ pages }) => pages).map(lettersOf)).toEqual([
      "One.1",
    ])
  })
})

describe("typing after a bad start", () => {
  test.concurrent("a document without a PDF", async ({ open }) => {
    const bench = await open({ "main.tex": article("One\\input{nowhere}") })
    expect((await bench.compile()).last).toEqual(done(false))
    await bench.compile({ "main.tex": article("One two.") })
    const typed = await bench.compile({ "main.tex": article("One zwei.") })
    expect(typed.last).toEqual(done(true))
    expect(lettersOf(lastPage(typed.previews))).toContain("zwei")
  })

  test.concurrent(
    "a preamble edited before the end of a run",
    async ({ open }) => {
      const main = (word: string, end: string) =>
        article(
          `One \\word{} ${end}.${"\n\\newpage\nMore.".repeat(4)}`,
          `\\newcommand{\\word}{${word}}${slowly(0.5)}`
        )
      const bench = await open({ "main.tex": main("old", "a") })
      await compileAndStop(bench, {})
      await bench.compile({ "main.tex": main("new", "a") })
      const typed = await bench.compile({ "main.tex": main("new", "zwei") })
      const [first] = typed.previews.flatMap(({ pages }) => pages)
      expect(lettersOf(first!)).toContain("newzwei")
    }
  )
})

describe("typing", () => {
  test.concurrent("sends only the page that changed", async ({ open }) => {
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
  })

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
    expect(lettersOf(lastPage(previews))).toBe("One.1")
    const more = await bench.compile({
      "main.tex": main(["parts/one", "new/more/two"]),
      "new/more/two.tex": "Two.",
    })
    expect(more.last).toEqual(done(true))
    expect(lettersOf(lastPage(more.previews))).toContain("Two.")
  })

  test.concurrent(
    "can be beside the folder of the main file",
    async ({ open }) => {
      const main = article(
        "Start \\input{../shared/text}\\include{../shared/part}\\input{near/by}"
      )
      const bench = await open(
        {
          "papers/first/main.tex": main,
          "papers/shared/text.tex": "Both.",
          "papers/shared/part.tex":
            "Part \\ref{here}.\\refstepcounter{section}\\label{here}",
          "papers/first/near/by.tex": "Near.",
        },
        { main: "papers/first/main.tex" }
      )
      const { last, previews, messages } = await bench.compile()
      expect(messages).toEqual([])
      expect(last).toEqual(done(true))
      const letters = (previews: DrawnPages[]) =>
        previews.flatMap(({ pages }) => pages.map(lettersOf)).join()
      expect(letters(previews)).toContain("StartBoth.")
      expect(letters(previews)).toContain("Part1.")
      expect(letters(previews)).toContain("Near.")
      const path = projectPath("papers/shared/text.tex")
      const places = await bench.session.sourceToPage!({ path, line: 1 })
      expect(places).toMatchObject([{ page: 0 }])

      const near = projectPath("papers/first/near/by.tex")
      const edited = await bench.compile({
        [path]: "Edited \\nonsense.",
        [near]: "\\nonsense",
        "papers/first/main.tex": main.replace(
          "}\\include",
          "}\\nonsense\\include"
        ),
      })
      expect(letters(edited.previews)).toContain("StartEdited.")
      expect(edited.messages).toEqual([
        `${path}:1 Undefined control sequence.`,
        "papers/first/main.tex:4 Undefined control sequence.",
        `${near}:1 Undefined control sequence.`,
      ])
    }
  )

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

describe("images and drawings", () => {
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
    "shows a page with an image, also after a new image",
    async ({ open }) => {
      const main = article(
        "\\includegraphics{dot.png}\n\\newpage\nText",
        "\\usepackage{graphicx}"
      )
      const [red, blue] = [await png("red"), await png("blue")]
      const bench = await open({ "main.tex": main, "dot.png": red })
      const first = await bench.compile()
      expect(first.last).toEqual(done(true))
      const again = await bench.compile({ "dot.png": blue })
      expect(again.last).toEqual(done(true))
      for (const [{ previews }, { bytes }] of [
        [first, red],
        [again, blue],
      ] as const) {
        const images = previews.flatMap(({ images }) => images)
        expect(images).toMatchObject([{ type: "png", data: bytes }])
        const pages = previews.flatMap(({ pages }) => pages)
        const { pdf, parts } = pages.find(({ page }) => page === 0)!
        expect(pdf).toBeNull()
        expect(parts[0]!.images).toEqual([
          { index: 1, id: images[0]!.id, page: 1 },
        ])
      }
      // The other page is as it was.
      expect(
        again.previews.flatMap(({ pages }) => pages.map(({ page }) => page))
      ).toEqual([0])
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

  test.concurrent(
    "a page with other operators is from the PDF",
    async ({ open }) => {
      const literal = "\\pdfextension literal page{0 Tr}"
      const bench = await open({
        "main.tex": article(`Text${literal}\n\\newpage\nText`),
      })
      const { previews, last } = await bench.compile()
      expect(last).toEqual(done(true))
      const pages = previews
        .flatMap(({ pages }) => pages)
        .toSorted((a, b) => a.page - b.page)
      expect(pages.map(({ pdf }) => pdf)).toMatchObject([{ page: 0 }, null])
      expect(previews.some(({ pdf }) => pdf !== undefined)).toBe(true)
    }
  )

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
    const [link] = pages.get(1)!.links
    const names = pages.get(0)!.destinations.map(({ name }) => name)
    expect(names).toContain((link!.to as { destination: string }).destination)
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
      "try('socket', function() return require('socket') end)",
      "try('write18', function() return status.shell_escape == 1 end)",
      "try('proc', function() return io.open('/proc/self/environ') end)",
      "texio.write_nl('RESULT ' .. table.concat(r, ' '))",
    ].join(" ")
    const bench = await open({ "main.tex": article(`\\directlua{${lua}}Text`) })
    const { events } = await bench.compile()
    const log = events.find((event) => event.type === "log")
    expect(log?.text.replaceAll(/\s+/g, " ")).toContain(
      "RESULT execute=nil popen=nil passwd=nil socket=false write18=false proc=nil"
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

test.concurrent(
  "dates the document today, also in its PDF",
  async ({ open }) => {
    const today = () =>
      new Date().toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      })
    const before = today()
    const bench = await open({ "main.tex": article("\\today") })
    const { previews } = await bench.compile()
    const shown = lettersOf(lastPage(previews)).replaceAll(/\s/g, "")
    // Midnight may come in between.
    const days = [before, today()].map((day) => day.replaceAll(/\s/g, ""))
    expect(days.some((day) => shown.includes(day))).toBe(true)
    const { data } = await bench.session.export("pdf")
    const pdf = new TextDecoder("latin1").decode(data as Uint8Array)
    expect(pdf).toContain(`CreationDate (D:${new Date().getFullYear()}`)
  }
)

describe("the driver", () => {
  test("leaves nothing in the browser's storage", async () => {
    const root = await navigator.storage.getDirectory()
    const names = async () => {
      const folder = await root.getDirectoryHandle("unitex-tex-checkpoints", {
        create: true,
      })
      const list: string[] = []
      for await (const name of folder.keys()) list.push(name)
      return list
    }
    const before = await names()
    const bench = await Workbench.open({ "main.tex": article("Text") })
    await bench.compile()
    // A session that ended badly has left its file, which this one cleared up.
    const own = (await names()).filter((name) => !before.includes(name))
    expect(own).toHaveLength(1)
    await bench.session.close()
    // The browser needs a moment for it.
    await expect.poll(names, { timeout: 15_000 }).not.toContain(own[0])
  })

  test("says what the server has no files for", async () => {
    const missing = [{ kind: "toolchain", name: "TeX Live" }]
    const driver = createTexDriver({ texliveUrl: "/nothing-here/" })
    expect(await driver.probe()).toMatchObject({ missing })
    const options = { shellEscape: false, clean: true, timeoutMs: 10_000 }
    await expect(
      driver.open(projectOf({ "main.tex": article("Text") }), options)
    ).rejects.toMatchObject({ data: { reason: "missing", missing } })

    // It has TeX Live for another engine only.
    const other = createTexDriver({ texliveUrl: "/no-format/" })
    const format = [{ kind: "toolchain", name: "Its LaTeX format" }]
    const fetching = vi.spyOn(globalThis, "fetch")
    expect(await other.probe()).toMatchObject({ missing: [] })
    // Only once someone has chosen it.
    const asked = fetching.mock.calls.map(([url]) => String(url))
    fetching.mockRestore()
    expect(asked).toEqual([expect.stringContaining(texliveVersion)])
    await expect(
      other.open(projectOf({ "main.tex": article("Text") }), options)
    ).rejects.toMatchObject({ data: { reason: "missing", missing: format } })
    expect(await other.probe()).toMatchObject({ missing: format })

    // Someone uploads it, and it is not loaded whole to know that.
    const cancel = vi.fn()
    const answer = (start: string, status = 200) =>
      new Response(
        new ReadableStream({
          start: (body) => body.enqueue(new TextEncoder().encode(start)),
          cancel,
        }),
        { status }
      )
    const later = vi.spyOn(globalThis, "fetch")
    later.mockResolvedValueOnce(answer("<!doctype html>"))
    expect(await other.probe()).toMatchObject({ missing: format })
    later.mockRejectedValueOnce(new TypeError("No connection"))
    expect(await other.probe()).toMatchObject({ missing: format })
    later.mockResolvedValueOnce(answer("W2TX"))
    expect(await other.probe()).toMatchObject({ missing: [] })
    expect(cancel).toHaveBeenCalledTimes(2)
    later.mockClear()
    expect(await other.probe()).toMatchObject({ missing: [] })
    expect(later).not.toHaveBeenCalled()
    later.mockRestore()

    expect(await createDriver().probe()).toMatchObject({ missing: [] })
  })

  test("a server in trouble does not lack the files", async () => {
    const driver = createTexDriver({ texliveUrl: "/broken/" })
    await expect(
      driver.open(projectOf({ "main.tex": article("Text") }), {
        shellEscape: false,
        clean: true,
        timeoutMs: 20_000,
      })
    ).rejects.toMatchObject({
      data: { reason: "crash", detail: "The server answered with 503" },
    })
    expect(await driver.probe()).toMatchObject({ missing: [] })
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
