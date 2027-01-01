// A main file in a folder, whose names count from there, as when people run
// LaTeX in it.
import type { Diagnostic } from "@unitex/compiler-api"
import type { ProjectPath } from "@unitex/project-model"
import { beforeEach, describe, expect, test, vi } from "vitest"

import { article, follow, open } from "../test/clean-session.ts"
import type { Bench } from "../test/node-session.ts"
import { type Colour, png } from "../test/pictures.ts"
import { lettersOf } from "../test/setup.ts"
import { Engine } from "./engine.ts"

// Each change also needs a clean run.
vi.setConfig({ testTimeout: 180_000 })

const main = "p/main.tex"
const shown = ({ viewer }: Bench) =>
  [...viewer.pages]
    .sort(([a], [b]) => a - b)
    .map(([, page]) => lettersOf(page))
    .join(" ")
/** Compiles, and returns what it says. */
async function messagesOf(bench: Bench) {
  let items: readonly Diagnostic[] = []
  const { viewer } = bench
  const take = viewer.take.bind(viewer)
  viewer.take = (event) => {
    if (event.type === "diagnostics") ({ items } = event)
    take(event)
  }
  await bench.compile()
  viewer.take = take
  return items.map(({ message, file, range }) => [
    file?.in === "project" ? `${file.path}:${range?.line}` : null,
    message,
  ])
}

test("./ and ../ count from the folder of the main file", async () => {
  const bench = open(
    {
      [main]: article(
        "\\input{./sec/a}\\input{./same}\\input{../same}\\input{sec/b}" +
          "\\include{./sec/c}\\include{../other/d}"
      ),
      "p/sec/a.tex": "Apple.",
      "p/same.tex": "Near.",
      "same.tex": "Far.",
      "sec/b.tex": "Root.",
      "p/sec/c.tex": "Cherry.",
      "other/d.tex": "Date.",
    },
    main
  )
  await follow(bench)
  expect(shown(bench)).toContain("Apple.Near.Far.Root.")
  expect(shown(bench)).toContain("Cherry.")
  expect(shown(bench)).toContain("Date.")
  await follow(bench, { "p/sec/a.tex": "Avocado.", "p/same.tex": "Close." })
  expect(shown(bench)).toContain("Avocado.Close.Far.Root.")
  await follow(bench, { "p/sec/c.tex": "Citrus.", "same.tex": "Away." })
  expect(shown(bench)).toContain("Avocado.Close.Away.Root.")
  expect(shown(bench)).toContain("Citrus.")
  // The nearer one now.
  await follow(bench, { "p/sec/b.tex": "Own." })
  expect(shown(bench)).toContain("Away.Own.")
  await follow(bench, { "p/sec/b.tex": null })
  expect(shown(bench)).toContain("Away.Root.")
})

test("a file in the folder of the main file can come later, and go", async () => {
  const bench = open(
    {
      [main]: article(
        "One.\\newpage\\IfFileExists{./sec/a.tex}{\\input{./sec/a}}{None.}" +
          "\\include{./sec/c}"
      ),
      "sec/a.tex": "Wrong.",
    },
    main
  )
  await follow(bench)
  expect(shown(bench)).toContain("None.")
  expect(await messagesOf(bench)).toEqual([[null, "No file ./sec/c.tex."]])
  await follow(bench, { "p/sec/a.tex": "Apple.", "p/sec/c.tex": "Cherry." })
  expect(shown(bench)).toContain("Apple.")
  expect(shown(bench)).toContain("Cherry.")
  expect(await messagesOf(bench)).toEqual([])
  await follow(bench, { "p/sec/a.tex": null, "p/sec/c.tex": null })
  expect(shown(bench)).toContain("None.")
  expect(shown(bench)).not.toContain("Cherry.")
})

test("an included file that is missing is reported in any folder", async () => {
  const bench = open({
    "main.tex": article("One.\\include{sec/c}"),
    "sec/a.tex": "",
  })
  expect(await messagesOf(bench)).toEqual([[null, "No file sec/c.tex."]])
})

test("images in the folder of the main file", async () => {
  const [red, blue, green]: Colour[] = [
    [200, 30, 30],
    [30, 30, 200],
    [30, 160, 30],
  ]
  const image = (colour: Colour) => png(colour)
  const bench = open(
    {
      [main]: article(
        "\\includegraphics{./img/x.png}\\includegraphics{y}" +
          "\\includegraphics{../img/z}",
        "\\usepackage{graphicx}\\graphicspath{{./img/}}"
      ),
      "p/img/x.png": image(red!),
      "p/img/y.png": image(blue!),
      "img/z.png": image(green!),
      "img/x.png": image(green!),
    },
    main
  )
  // `follow` also compares the images with the files that the list names.
  await follow(bench)
  const images = () =>
    bench.viewer.pages
      .get(0)!
      .parts[0]!.images.map(({ id }) => bench.viewer.images.get(id)!.data)
  expect(images()).toEqual([image(red!), image(blue!), image(green!)])
  await follow(bench, { "p/img/x.png": image(blue!) })
  await follow(bench, { "p/img/y.png": image(green!) })
  expect(images()[0]).toEqual(image(blue!))
})

test("files that the document writes are in the folder of the main file", async () => {
  const bench = open(
    {
      [main]: article(
        "\\newwrite\\out\\immediate\\openout\\out=./sec/made.tex " +
          "\\immediate\\write\\out{Made.}\\immediate\\closeout\\out" +
          "\\input{./sec/made}\\input{./sec/a}\\tableofcontents\\section{Title}"
      ),
      "p/sec/a.tex": "Apple.",
      "sec/made.tex": "Wrong.",
    },
    main
  )
  await follow(bench)
  expect(shown(bench)).toContain("Made.Apple.")
  expect(shown(bench)).toMatch(/Title.*Title/)
  await follow(bench, { "p/sec/a.tex": "Avocado." })
  expect(shown(bench)).toContain("Made.Avocado.")
})

/** As little as BibTeX needs. */
const style = String.raw`ENTRY{title}{}{}
FUNCTION{book}{"\bibitem{" cite$ * "}" * write$ newline$ title write$ newline$}
FUNCTION{start}{"\begin{thebibliography}{9}" write$ newline$}
FUNCTION{finish}{"\end{thebibliography}" write$ newline$}
READ
EXECUTE{start}
ITERATE{call.type$}
EXECUTE{finish}
`

test("bibliographies and indexes in the folder of the main file", async () => {
  const book = (title: string) =>
    `@book{key, title={${title}}, author={A. Author}, publisher={P}, year=2000}\n`
  const bench = open(
    {
      [main]: article(
        "A \\cite{key}\\index{Apple}\\bibliographystyle{./plainer}" +
          "\\bibliography{./refs}\\printindex",
        "\\usepackage{imakeidx}\\makeindex[options=-s ./mine]"
      ),
      "p/refs.bib": book("Zebra"),
      "refs.bib": book("Wrong"),
      "p/plainer.bst": style,
      "p/mine.ist": 'delim_0 " ... "\n',
    },
    main
  )
  await follow(bench)
  expect(shown(bench)).toContain("A[1]")
  expect(shown(bench)).toContain("Zebra")
  expect(shown(bench)).toContain("Apple...1")
  await follow(bench, { "p/refs.bib": book("Horse") })
  expect(shown(bench)).toContain("Horse")
})

test("messages and jumps name the files of the main file's folder", async () => {
  const filler = (word: string) => `${word} words. \\newpage\n`
  const bench = open(
    {
      [main]: article(
        "\\input{./sec/a}\\input{../b}\\include{./sec/c}\n\\nonsense"
      ),
      "p/sec/a.tex": `${filler("Apple")}\n\\nonsense`,
      "sec/a.tex": "Wrong.",
      "b.tex": `${filler("Banana")}\n\\nonsense`,
      "p/sec/c.tex": `${filler("Cherry")}\n\\nonsense`,
    },
    main
  )
  const undefinedAt = (place: string) => [place, "Undefined control sequence."]
  expect(await messagesOf(bench)).toEqual([
    undefinedAt("p/sec/a.tex:3"),
    undefinedAt("b.tex:3"),
    undefinedAt("p/sec/c.tex:3"),
    undefinedAt("p/main.tex:5"),
  ])
  const pages = ["p/sec/a.tex", "b.tex", "p/sec/c.tex"].map((path) => {
    const location = { path: path as ProjectPath, line: 1 }
    const [box] = bench.session.sourceToPage(location)
    expect(box).toBeDefined()
    const { page, x, y, width, height } = box!
    const point = { page, x: x + width / 2, y: y + height / 2 }
    expect(bench.session.pageToSource(point)).toMatchObject(location)
    return page
  })
  expect(new Set(pages).size).toBe(3)
})

test("a stop while typing in a file of the folder equals a clean run", async () => {
  const pages = (word: string) =>
    Array.from({ length: 12 }, (_, i) => `${word} ${i}.\\newpage`).join("\n\n")
  const bench = open(
    {
      [main]: article("\\input{./sec/a}\\input{./sec/b}"),
      "p/sec/a.tex": pages("Apple"),
      "p/sec/b.tex": pages("Banana"),
    },
    main
  )
  await follow(bench)
  await follow(bench, {
    "p/sec/a.tex": pages("Apple").replace("Apple 3", "Avocado 3"),
  })
  expect(bench.session.stats.stops).toBeGreaterThan(0)
  await follow(bench, {
    "p/sec/b.tex": pages("Banana").replace("Banana 3", "Berry 3"),
  })
})

test("files can be named from the project's folder too", async () => {
  // Also in the folder of the main file, where TeX runs.
  const bench = open(
    {
      "a/p/main.tex": article(
        "\\input{a/p/one}\\include{a/p/two}\\include{a/p/s/t/three}" +
          "\\include{s/four}\\newwrite\\out\\immediate\\openout\\out=a/p/s/made " +
          "\\immediate\\write\\out{Made.}\\immediate\\closeout\\out" +
          "\\input{a/p/s/made}\\tableofcontents"
      ),
      "a/p/one.tex": "One.",
      "a/p/two.tex": "\\section{Two}",
      "a/p/s/t/three.tex": "\\section{Three}",
      "s/four.tex": "\\section{Four}",
    },
    "a/p/main.tex"
  )
  await follow(bench)
  expect(bench.viewer.errors).toEqual([])
  for (const word of ["One.", "Made."]) expect(shown(bench)).toContain(word)
  // Each is also in the list of contents, so the auxiliary files are read.
  for (const word of ["Two", "Three", "Four"])
    expect(shown(bench).split(word)).toHaveLength(3)
  await follow(bench, { "a/p/s/t/three.tex": "\\section{Third}" })
  expect(shown(bench).split("Third")).toHaveLength(3)
})

test("Lua finds files from both folders, as all others do", async () => {
  const read = (path: string) =>
    `\\directlua{local f=io.open('${path}') tex.print(f and f:read('*a') or 'None.') if f then f:close() end}`
  const bench = open(
    {
      [main]: article(
        `${read("s/one.txt")}${read("p/two.txt")}${read("three.txt")}` +
          "\\directlua{dofile('s/four.lua') tex.print(lfs.isfile('s/one.txt') and 'Five.' or 'None.')}"
      ),
      "s/one.txt": "One.",
      "p/two.txt": "Two.",
      "p/three.txt": "Three.",
      "s/four.lua": "tex.print('Four.')",
    },
    main
  )
  await follow(bench)
  expect(shown(bench)).toContain("One.Two.Three.Four.Five.")
  await follow(bench, { "s/one.txt": "First.", "p/two.txt": "Second." })
  expect(shown(bench)).toContain("First.Second.")
  // The nearer one comes, and goes.
  await follow(bench, { "p/s/one.txt": "Near." })
  expect(shown(bench)).toContain("Near.Second.")
  await follow(bench, { "p/s/one.txt": null })
  expect(shown(bench)).toContain("First.Second.")
  await follow(bench, { "s/one.txt": null })
  expect(shown(bench)).toContain("None.Second.")
})

describe("a name that was a file and a folder", () => {
  const filler = (from: number) =>
    Array.from({ length: 4 }, (_, i) => `Page ${from + i}.\\newpage\n\n`).join(
      ""
    )
  /** Each page has a checkpoint, so an edit at the end goes back to one. */
  const text = (middle: string, last: string) =>
    article(`${filler(1)}${middle}\n\n${filler(5)}${last}`)
  const restored = vi.spyOn(Engine.prototype, "restore")
  beforeEach(() => void restored.mockClear())
  /** Also those of which nobody hears, because they are only to save time. */
  const failed = () =>
    restored.mock.results.filter(({ type }) => type === "throw")

  test.each([false, true])(
    "a file can have the name of a folder for a while, caret at rest: %s",
    async (rests) => {
      const include = "\\include{sec/a}"
      const bench = open(
        { [main]: text(include, "Last."), "sec/a.tex": "Two." },
        main
      )
      const rest = async () => {
        if (!rests) return
        const line = text(include, "").split("\n").length - 2
        const path = main as ProjectPath
        await bench.session.prepareAt({ path, line })
      }
      await follow(bench)
      await rest()
      bench.change({ "p/sec": "A file." })
      await bench.compile()
      // LaTeX has no place for its .aux file now.
      expect(bench.viewer.end).toBe("done")
      expect(bench.viewer.errors[0]).toContain("sec/a.aux")
      await follow(bench, { "p/sec": null })
      for (const word of ["First.", "Second.", "Third."]) {
        await rest()
        await follow(bench, { [main]: text(include, word) })
        expect(shown(bench)).toContain(word)
      }
      await follow(bench, { "sec/a.tex": "Three." })
      expect(shown(bench)).toContain("Three.")
      expect(restored).toHaveBeenCalled()
      expect(failed()).toEqual([])
    }
  )

  test("a folder that the document makes", async () => {
    const make = "\\directlua{os.remove('x.txt') assert(lfs.mkdir('x.txt'))}"
    const bench = open({ [main]: text(make, "Last."), "p/x.txt": "x" }, main)
    await follow(bench)
    for (const word of ["First.", "Second."]) {
      await follow(bench, { [main]: text(make, word) })
      expect(shown(bench)).toContain(word)
    }
    // And no longer.
    await follow(bench, { [main]: text("\\input{x.txt}", "Last.") })
    expect(failed()).toEqual([])
  })
})
