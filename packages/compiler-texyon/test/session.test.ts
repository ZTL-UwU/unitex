import { inflateSync } from "node:zlib"

import { CompilerError, type PageImage } from "@unitex/compiler-api"
import { afterEach, describe, expect, test } from "vitest"

import { packages } from "./node-engine.ts"
import { sampleFiles } from "./samples.ts"
import { virtualFont } from "./virtual-font.ts"
import { countLeaks, open, type Files, type TestSession } from "./setup.ts"

afterEach(() => expect(countLeaks()).toBe(0))

const viewport = { first: 0, last: 0 }
const wrap = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`
const at = (path: string, line: number) => ({ path: path as never, line })
const filler = "Words that fill a line and then another one. ".repeat(40)
/** Long enough that the engine stops after the page in view. */
const long = (pages: number, last = "") =>
  wrap(
    Array.from({ length: pages }, (_, i) => `Page ${i}. ${filler}\n\\newpage`)
      .concat(last || "The end.")
      .join("\n")
  )
/** A PDF with its compressed parts readable. */
const inflated = (pdf: Uint8Array) =>
  Buffer.from(pdf)
    .toString("latin1")
    .replaceAll(/stream\r?\n(.*?)\r?\nendstream/gs, (all, data: string) => {
      try {
        return inflateSync(Buffer.from(data, "latin1")).toString("latin1")
      } catch {
        return all
      }
    })
const versions = ({ pages }: TestSession) => pages.map((page) => page.version)

describe("previews", () => {
  test("have the page in view first, and the others later", async () => {
    const files = { "main.tex": long(8) }
    const session = await open(files)
    await session.compile({ viewport })
    session.update({ "main.tex": files["main.tex"].replace("Words", "Text") })
    // As in a document that takes long.
    const before = versions(session)
    const { previews, events } = await session.compile({ viewport, scale: 2 })
    expect(previews.at(-1)).toMatchObject({ complete: true, pageCount: 9 })
    expect(events.at(-1)).toMatchObject({ type: "done", ok: true })
    const [first] = session.pages
    expect(first!.image).toMatchObject({ page: 0, scale: 2 })
    expect(first!.version).not.toBe(before[0])
    expect(versions(session).slice(1)).toEqual(before.slice(1))
  })

  test("take the scale that the viewer asks for during the build", async () => {
    // The reference needs another pass, so page 1 goes out twice.
    const session = await open({
      "main.tex": wrap("See \\ref{last}.\n\\section{Last}\\label{last}"),
    })
    session.callMs = 2000
    const asked: Promise<PageImage[]>[] = []
    const { previews } = await session.compile({}, ({ type }) => {
      if (type === "preview" && asked.length === 0) {
        asked.push(session.session.drawPages([0], 2.5))
      }
    })
    const [image] = await asked[0]!
    image!.bitmap.close()
    const scales = previews.map(({ pages }) => pages[0]?.image?.scale)
    expect(scales[0]).toBe(1)
    expect(scales.length).toBeGreaterThan(1)
    expect(scales.at(-1)).toBe(2.5)
  })

  test("have the text even if the viewport moves to unseen pages", async () => {
    const session = await open({ "main.tex": long(6) })
    await session.compile({ viewport })
    expect(session.pages[5]!.image).toBeNull()
    await session.compile({
      viewport: { first: 5, last: 5 },
      fullPreview: true,
    })
    expect(session.pages[5]!.image).not.toBeNull()
  })

  test("lose nothing when a compile is stopped", async () => {
    const files = { "main.tex": long(8) }
    const session = await open(files)
    session.callMs = 2000
    await session.compile({ viewport })
    const text = files["main.tex"]
    session.update({ "main.tex": text.replaceAll("Words", "Letters") })
    const stopped = await session.compile({ viewport }, ({ type }) => {
      if (type === "preview") session.session.cancel()
    })
    expect(stopped.last.type).toBe("cancelled")
    const { last } = await session.compile({ viewport })
    expect(last.type).toBe("done")
    for (const page of await session.draw()) expect(page.isShown).toBe(true)
  })

  test("go on with the same numbers in a new engine", async () => {
    const files = { "main.tex": long(2) }
    const session = await open(files)
    await session.compile()
    const before = new Set(versions(session))
    session.engine.failNext = 1
    const { last, previews } = await session.compile()
    expect(last).toMatchObject({ type: "done", ok: true })
    expect(session.engines).toHaveLength(2)
    expect(previews.at(-1)!.full).toBe(false)
    for (const version of versions(session))
      expect(before).not.toContain(version)
  })

  test("fail if a new engine breaks as well", async () => {
    const session = await open({ "main.tex": wrap("Text") })
    await session.compile()
    const start = session.session
    session.engine.failNext = 1
    const original = session.engines.push.bind(session.engines)
    session.engines.push = (engine) => {
      engine.failNext = 1
      return original(engine)
    }
    await expect(start.compile({ revision: 0 }, () => {})).rejects.toThrow(
      "unreachable"
    )
  })

  test("have links by name, which stay when the target moves", async () => {
    const body = (extra: string) =>
      `\\hyperref[t]{Go} \\href{https://a.example/}{Out}\n\\newpage\n${extra}\\section{T}\\label{t}`
    const preamble = "\\usepackage{hyperref}"
    const session = await open({ "main.tex": wrap(body(""), preamble) })
    await session.compile()
    const { links } = session.pages[0]!
    expect(links.map(({ to }) => to)).toEqual([
      { destination: "section.1" },
      { url: "https://a.example/" },
    ])
    for (const { box } of links) {
      expect(box.width).toBeGreaterThan(5)
      expect(box.height).toBeGreaterThan(5)
    }
    const spot = () =>
      session.pages[1]!.destinations.find(({ name }) => name === "section.1")!
    const [version] = versions(session)
    const { y } = spot()
    session.update({
      "main.tex": wrap(body("Something above it.\n\n"), preamble),
    })
    await session.compile()
    expect(versions(session)[0]).toBe(version)
    expect(spot().y).toBeGreaterThan(y + 5)
  })
})

describe("references", () => {
  const text = wrap(
    "\\tableofcontents\nSee \\ref{b} and \\pageref{b}.\n\\newpage\n\\section{B}\\label{b}"
  )

  test("settle by themselves", async () => {
    const session = await open({ "main.tex": text })
    const { items, previews } = await session.compile({ viewport })
    expect(items).toEqual([])
    // At once, and then the right numbers.
    expect(previews.map(({ complete }) => complete)).toEqual([false, true])
  })

  test("come later in a document that takes long", async () => {
    const session = await open({ "main.tex": text })
    session.callMs = 2000
    await session.compile({ viewport })
    session.update({
      "main.tex": text.replace("\\section{B}", "\\section{A}\\section{B}"),
    })
    const { items, previews } = await session.compile({ viewport })
    expect(items).toEqual([])
    expect(previews.map(({ complete }) => complete)).toEqual([false, true])
  })

  test("change in one step once there are pages", async () => {
    const session = await open({ "main.tex": text })
    await session.compile({ viewport })
    session.update({
      "main.tex": text.replace("\\section{B}", "\\section{A}\\section{B}"),
    })
    const { items, previews } = await session.compile({ viewport })
    expect(items).toEqual([])
    expect(previews).toHaveLength(1)
  })

  test("give up on a document that never settles", async () => {
    // Its label moves to the other page each time.
    const flip = wrap(
      "\\makeatletter\\ifodd\\numexpr0\\@ifundefined{r@x}{}{\\pageref{x}}\\relax\\newpage\\fi\nA\\label{x}\\makeatother",
      "\\makeatletter\\def\\pageref#1{\\expandafter\\expandafter\\expandafter\\@secondoftwo\\csname r@#1\\endcsname}\\makeatother"
    )
    const session = await open({ "main.tex": flip })
    const { last } = await session.compile()
    expect(last.type).toBe("done")
    const count = session.engine.calls.length
    session.update({ "main.tex": `${flip}% more` })
    await session.compile()
    expect(session.engine.calls.length - count).toBeLessThan(8)
  })
})

test("columns are those of the user's first line", async () => {
  const session = await open({
    "main.tex":
      "\\documentclass{article}\\begin{document}é 😀 \\nosuch A\\end{document}",
  })
  const { items } = await session.compile()
  expect(items).toContainEqual(
    expect.objectContaining({ range: { line: 1, column: 45, endColumn: 52 } })
  )
})

describe("the bibliography", () => {
  const text = wrap("\\cite{a}\n\\bibliographystyle{plain}\\bibliography{refs}")
  const files: Files = {
    "main.tex": text,
    "refs.bib":
      "@book{a, title={T}, author={A}, publisher={P}, year=2020}\n@book{b, title={U}, author={B}, publisher={P}, year=2021}",
  }

  test("is made again only when its inputs change", async () => {
    const session = await open(files)
    expect((await session.compile()).items).toEqual([])
    expect(session.bibtexRuns).toBe(1)
    session.update({ "main.tex": text.replace("\\cite", "Text \\cite") })
    await session.compile()
    expect(session.bibtexRuns).toBe(1)
    session.update({ "main.tex": text.replace("{a}", "{b}") })
    expect((await session.compile()).items).toEqual([])
    expect(session.bibtexRuns).toBe(2)
    session.update({ "refs.bib": String(files["refs.bib"]).replace("U", "V") })
    await session.compile()
    expect(session.bibtexRuns).toBe(3)
  })

  test("reports what BibTeX says, at the right place", async () => {
    const session = await open({
      ...files,
      "refs.bib": "@book{a, title={T}\n\n author={A}}",
    })
    const { items } = await session.compile()
    expect(items).toContainEqual(
      expect.objectContaining({
        severity: "error",
        file: { in: "project", path: "refs.bib" },
      })
    )
  })

  test("names a missing database and a missing style", async () => {
    const rest = { "main.tex": text }
    const without = await open(rest)
    expect(JSON.stringify((await without.compile()).items)).toContain(
      "refs.bib"
    )
    const style = await open({
      ...files,
      "main.tex": text.replace("{plain}", "{nosuch}"),
    })
    expect(JSON.stringify((await style.compile()).items)).toContain(
      "nosuch.bst"
    )
  })

  test("has databases that the document writes itself", async () => {
    const own = (title: string) =>
      `\\begin{filecontents}{refs.bib}\n@book{a, title={${title}}, author={É},\n\n publisher={P}, year=2020}\n\\end{filecontents}\n${text}`
    const session = await open({ "main.tex": own("One") })
    const { items, events } = await session.compile()
    expect(items).toEqual([])
    // Nor does the log show how we know, though TeX breaks long lines in it.
    const log = events.flatMap((e) => (e.type === "log" ? e.text : [])).join("")
    expect(log).toContain("LaTeX2e")
    expect(log).not.toMatch(/unitex|publisher/)
    const [before] = await session.draw()
    session.update({ "main.tex": own("Another") })
    expect((await session.compile()).items).toEqual([])
    const [after] = await session.draw()
    expect(after!.ink).toBeGreaterThan(before!.ink)
    // The project's own comes first, as if LaTeX had not written over it.
    session.update({ "refs.bib": String(files["refs.bib"]) })
    expect((await session.compile()).items).toEqual([])
    const [mine] = await session.draw()
    expect(mine!.hash).not.toBe(after!.hash)
  })

  test("reads the user's database after one that LaTeX writes", async () => {
    // As REVTeX does, whose BibTeX style needs what is in that file.
    const session = await open({
      "refs.bib": String(files["refs.bib"]),
      "main.tex": String.raw`\documentclass{article}
\newwrite\notes\immediate\openout\notes=\jobname Notes.bib
\begin{document}\cite{a,note}
\immediate\write\notes{@misc{note, author={N}, title={Written}, note={\string\emph{100\string\%}}}}
\immediate\closeout\notes
\bibliographystyle{plain}\bibliography{\jobname Notes,refs}
\end{document}`,
    })
    expect((await session.compile()).items).toEqual([])
    expect(session.bibtexRuns).toBe(1)
  })

  test("uses the project's .bbl if there is no database", async () => {
    const rest = { "main.tex": text }
    const session = await open({
      ...rest,
      "main.bbl":
        "\\begin{thebibliography}{1}\\bibitem{a} From elsewhere.\\end{thebibliography}",
    })
    expect((await session.compile()).items).toEqual([])
    expect(session.bibtexRuns).toBe(0)
  })
})

describe("missing text", () => {
  const virtual = "\\font\\virtual=virtual \\virtual"
  const page = (font: string, extra = "") =>
    wrap(`${font} Words in this font${extra}\n\\newpage\n\\rmfamily More\n`)

  test("is reported, and still there after an edit elsewhere", async () => {
    const files = { "main.tex": page(virtual), ...virtualFont() }
    const session = await open(files)
    const { items } = await session.compile()
    expect(items).toEqual([])
    expect(session.incomplete).toBe(true)
    // If this fails, Texyon draws them now, and the README of S2 is out of date.
    const other = await open({ "main.tex": page("") })
    await other.compile()
    const [withVirtual, normal] = [await session.draw(), await other.draw()]
    expect(withVirtual[0]!.ink).toBeLessThan(normal[0]!.ink / 2)

    await session.compile()
    expect(session.incomplete).toBe(true)
    session.update({ "main.tex": page(virtual).replace("More", "Less") })
    await session.compile()
    expect(session.incomplete).toBe(true)
    session.update({ "main.tex": page("") })
    await session.compile()
    expect(session.incomplete).toBe(false)
  })

  test("is in the PDF", async () => {
    const fonts = async (font: string) => {
      const session = await open({ "main.tex": page(font), ...virtualFont() })
      await session.compile()
      const { data, diagnostics } = await session.session.export()
      expect(diagnostics).toEqual([])
      const pdf = inflated(data!)
      return new Set(
        Array.from(pdf.matchAll(/\/FontName\s*\/[A-Z]{6}\+(\w+)/g), (m) => m[1])
      )
    }
    expect(await fonts(virtual)).toContain("CMR10")
    expect(await fonts("")).not.toContain("CMR10")
  })

  test("is reported for an EPS figure", async () => {
    const eps =
      "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 90 60\n0 0 moveto 9 9 lineto stroke\n%%EOF\n"
    const preamble = "\\usepackage{graphicx}"
    const session = await open({
      "main.tex": wrap("\\includegraphics{a.eps}", preamble),
      "a.eps": eps,
    })
    await session.compile()
    expect(session.incomplete).toBe(true)
    const { data, diagnostics } = await session.session.export()
    expect(data).toBeNull()
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ message: "The PDF could not be written." })
    )
  })
})

describe("files", () => {
  test("of an old build do not hide the engine's own", async () => {
    const session = await open({
      "main.tex": wrap("\\section{A}\\label{a}\\ref{a}"),
      "main.aux": "\\relax\n",
      "main.toc": "nonsense",
    })
    expect((await session.compile()).items).toEqual([])
  })

  test("can differ by the ending .tex alone", async () => {
    const session = await open({
      "main.tex": wrap("\\input{notes}"),
      notes: "Not this",
      "notes.tex": "But this",
    })
    expect((await session.compile()).last).toMatchObject({ ok: true })
  })

  test("can be a PDF that is nothing but text", async () => {
    const files = sampleFiles("latex-images")
    const asText = (file: string | Uint8Array) =>
      typeof file === "string" ? file : Buffer.from(file).toString("latin1")
    const session = await open(
      Object.fromEntries(
        Object.entries(files).map(([path, file]) => [
          path,
          path.endsWith(".pdf") ? asText(file) : file,
        ])
      )
    )
    expect((await session.compile()).last).toMatchObject({ ok: true })
    expect(session.engines).toHaveLength(1)
  })

  test("may have the main one in a folder", async () => {
    const session = await open(
      {
        "sub/my paper.tex": wrap("\\section{A}\\label{a}\\ref{a} \\input{b}"),
        "b.tex": "B",
      },
      { main: "sub/my paper.tex" }
    )
    expect((await session.compile()).items).toEqual([])
    expect((await session.session.export()).data).not.toBeNull()
  })

  test("without the main one are no crash", async () => {
    const session = await open({ "main.tex": wrap("A") })
    await session.compile()
    session.update({}, ["main.tex"])
    const { last, items } = await session.compile()
    expect(last).toMatchObject({ type: "done", ok: false })
    expect(items).toMatchObject([
      { message: "The main file main.tex is missing." },
    ])
    session.update({ "main.tex": "" })
    const empty = await session.compile()
    expect(empty.last).toMatchObject({ type: "done", ok: false })
    expect(empty.items).not.toEqual([])
    session.update({ "main.tex": wrap("B") })
    expect((await session.compile()).last).toMatchObject({ ok: true })
  })

  test("wait for the package index if one is missing", async () => {
    const text = wrap("A", "\\usepackage{ifthen}")
    const session = await open(
      { "main.tex": text },
      { bundle: packages, isLate: true }
    )
    const { events, items } = await session.compile({ viewport })
    expect(items).toEqual([])
    expect(events).toContainEqual({ type: "progress", stage: "loading" })
  })

  test("are asked for again after the connection was lost", async () => {
    const session = await open({ "main.tex": wrap("A") }, { bundle: packages })
    await session.compile()
    session.packages.unread.add("some.sty")
    const before = versions(session)
    await session.compile()
    // The engine started again, so its pages have new versions.
    expect(versions(session)).not.toEqual(before)
    expect(session.packages.unread.size).toBe(0)
  })
})

describe("prepare", () => {
  const openLong = async (files: Files) => {
    const session = await open(files)
    session.callMs = 200
    return session
  }
  const text = long(60, "Last \\ref{a}\\label{a}")
  const line = 40

  test("changes no page, and typing goes on from there", async () => {
    const session = await openLong({ "main.tex": text })
    await session.compile({ viewport })
    const { calls } = session.engine
    const before = versions(session)
    const count = calls.length
    await session.session.prepare(at("main.tex", line))
    expect(calls.slice(count)).toEqual(["forwardSearch", "compile"])
    await session.compile({ viewport })
    expect(versions(session)).toEqual(before)

    // Type at the end of the line that was prepared.
    const lines = text.split("\n")
    for (const word of ["x", "xy", "xyz and"]) {
      const typed = lines.with(line - 1, lines[line - 1] + word).join("\n")
      session.update({ "main.tex": typed })
      await session.compile({ viewport })
      const fresh = await open({ "main.tex": typed })
      await fresh.compile()
      expect(await session.draw()).toEqual(await fresh.draw())
    }
  })

  test("does nothing for a place that is not there", async () => {
    const session = await openLong({ "main.tex": text })
    await session.compile({ viewport })
    const count = session.engine.calls.length
    await session.session.prepare(at("nosuch.tex", 1))
    await session.session.prepare(at("main.tex", 1e6))
    expect(session.engine.calls.slice(count)).not.toContain("compile")
  })

  test("lets a compile go first, and only the last one counts", async () => {
    const session = await openLong({ "main.tex": text })
    await session.compile({ viewport })
    const count = session.engine.calls.length
    const compiled = session.compile({ viewport })
    const prepared = [10, 20, 30].map((n) =>
      session.session.prepare(at("main.tex", n))
    )
    await Promise.all([compiled, ...prepared])
    const calls = session.engine.calls.slice(count)
    expect(calls.filter((call) => call === "forwardSearch")).toHaveLength(1)
    // Nothing after it but its own compile.
    expect(calls.slice(-2)).toEqual(["forwardSearch", "compile"])
  })
})

describe("stopping", () => {
  test("happens between two steps, and before the first", async () => {
    const session = await open({ "main.tex": long(60, "\\ref{a}\\label{a}") })
    // The first build is too long to wait for the references.
    session.callMs = 2000
    session.onPause = () => session.session.cancel()
    const { last, previews } = await session.compile({ viewport })
    expect(session.pauses).toBe(1)
    expect(last.type).toBe("cancelled")
    expect(previews.length).toBeGreaterThan(0)

    const compiled = session.compile({ viewport })
    session.session.cancel()
    expect((await compiled).last.type).toBe("cancelled")
    session.onPause = () => {}
    const after = await session.compile({ viewport })
    expect(after.last).toMatchObject({ type: "done", ok: true })
    expect(after.items).toEqual([])
  })

  test("is not needed to export what was compiled", async () => {
    const session = await open({ "main.tex": wrap("A") })
    await session.compile()
    session.update({ "main.tex": wrap("\\nosuch") })
    const { revision, data, diagnostics } = await session.session.export()
    expect(revision).toBe(0)
    expect(data).not.toBeNull()
    expect(diagnostics).toEqual([])
  })

  test("rejects an export", async () => {
    const session = await open({ "main.tex": wrap("A") })
    await session.compile()
    const exported = session.session.export()
    session.session.cancel()
    await expect(exported).rejects.toBeInstanceOf(CompilerError)
    expect((await session.session.export()).data).not.toBeNull()
  })
})

describe("jumps", () => {
  test("give boxes from their top-left corner", async () => {
    const session = await open({
      "main.tex": wrap("First line.\n\nSecond line.\n"),
    })
    await session.compile()
    const [first] = await session.session.sourceToPage(at("main.tex", 4))
    const [second] = await session.session.sourceToPage(at("main.tex", 6))
    // 72 pt and the header above the text, as LaTeX places it.
    expect(first).toMatchObject({ page: 0 })
    expect(first!.y).toBeGreaterThan(120)
    expect(first!.y).toBeLessThan(135)
    expect(second!.y - first!.y).toBeCloseTo(12, 0)
    expect(first!.height).toBeGreaterThan(5)
    const point = { page: 0, x: first!.x + 5, y: first!.y + 3 }
    expect(await session.session.pageToSource(point)).toEqual({
      path: "main.tex",
      line: 4,
    })
  })

  test("find paths with spaces and Chinese characters", async () => {
    const path = "第一章 笔记/é a.tex"
    const session = await open({
      "main.tex": wrap(`Above.\n\n\\input{${path}}`),
      [path]: "Words in the file.\n",
    })
    await session.compile()
    const [box] = await session.session.sourceToPage(at(path, 1))
    expect(box).toBeDefined()
    const point = { page: 0, x: box!.x + 5, y: box!.y + 3 }
    expect(await session.session.pageToSource(point)).toEqual({ path, line: 1 })
  })
})

test("lists commands that one can type", async () => {
  const session = await open({
    "main.tex": wrap("A", "\\newcommand{\\mine}[2][x]{#1#2}"),
  })
  expect(await session.session.commands()).toEqual([])
  await session.compile()
  const commands = await session.session.commands()
  expect(commands).toContainEqual({
    name: "mine",
    args: 2,
    optionalFirst: true,
  })
  expect(commands.map(({ name }) => name)).toContain("section")
  expect(commands.filter(({ name }) => /[@:_]./.test(name))).toEqual([])
})
