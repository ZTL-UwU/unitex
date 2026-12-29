import type { Diagnostic } from "@unitex/compiler-api"
import { afterEach, describe, expect, test as base, vi } from "vitest"

import { article, lettersOf, Workbench } from "./setup.ts"

type Files = Record<string, string | null>

/** Its `compile` tells what the pages show after it. */
async function start(files: Record<string, string>, main = "main.tex") {
  const bench = await Workbench.open(files, { main })
  const pages = new Map<number, string>()
  return {
    bench,
    async compile(files: Files = {}) {
      const { events, last, messages, previews } = await bench.compile(files)
      for (const { pageCount, pages: changed } of previews) {
        for (const page of changed) pages.set(page.page, lettersOf(page))
        for (const page of pages.keys())
          if (page >= pageCount) pages.delete(page)
      }
      const items = events.flatMap((event) =>
        event.type === "diagnostics" ? [event.items] : []
      )
      return {
        ok: last.type === "done" && last.ok,
        shown: [...pages.values()].join("|"),
        messages,
        items: items.at(-1) as Diagnostic[],
      }
    },
  }
}
const book = (key: string, title: string) =>
  `@book{${key},author={Author},title={${title}},publisher={Press},year=2026}\n`
const bibliography = (style = "plain") =>
  `\\bibliographystyle{${style}}\\bibliography{refs}`

/** Tests run at the same time, so each one closes its own sessions. */
const test = base.extend<{ open: typeof start }>({
  open: async ({}, use) => {
    const benches: Workbench[] = []
    await use(async (files, main) => {
      const started = await start(files, main)
      benches.push(started.bench)
      return started
    })
    await Promise.all(benches.map(({ session }) => session.close()))
  },
})

afterEach(() => void vi.restoreAllMocks())

/** Sees what starts BibTeX and MakeIndex, and can give other addresses. */
function watchPrograms(change = (url: string) => url) {
  const started: string[] = []
  const { postMessage } = Worker.prototype
  vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
    this: Worker,
    message: { role?: string; url?: string },
    options
  ) {
    if (message.role === "program") {
      started.push(message.url!.includes("bibtex") ? "BibTeX" : "MakeIndex")
      message = { ...message, url: change(message.url!) }
    }
    postMessage.call(this, message, options as object)
  })
  return started
}

test.concurrent(
  "files beside a main file in a folder, with spaces and an included bibliography",
  async ({ open }) => {
    const { compile } = await open(
      {
        "my paper/the main.tex": article(
          "A \\cite{key}\\index{Apple}.\\include{parts/two}\\include{the end}\\printindex",
          "\\usepackage{imakeidx}\\makeindex[options=-s mine]"
        ),
        "my paper/parts/two.tex": "Two.",
        "my paper/the end.tex":
          "\\bibliographystyle{plain.bst}\\bibliography{refs.bib,../more}",
        "my paper/refs.bib": book("key", "Zebra"),
        "my paper/mine.ist": 'delim_0 " ... "\n',
        "refs.bib": book("key", "Wrong"),
        "mine.ist": 'delim_0 " wrong "\n',
        "more.bib": "",
      },
      "my paper/the main.tex"
    )
    const first = await compile()
    expect(first.shown, first.messages.join("\n")).toContain("A[1]")
    expect(first.shown).toContain("Two.")
    expect(first.shown).toContain("Zebra")
    expect(first.shown).toContain("Apple...1")
    expect(first.messages).toEqual([])

    const twice = await compile({
      "my paper/refs.bib": book("key", "Zebra") + book("key", "Horse"),
    })
    expect(twice.messages).toEqual(["my paper/refs.bib:2 Repeated entry"])

    // The two others are still there.
    const gone = await compile({
      "my paper/refs.bib": null,
      "refs.bib": null,
    })
    const [missing] = gone.items.filter(({ severity }) => severity === "error")
    expect(missing).toMatchObject({
      message: "I couldn't open database file refs.bib",
      file: null,
      range: null,
    })
  }
)

describe("several bibliographies", () => {
  test.concurrent("of chapters follow the database", async ({ open }) => {
    const chapter = (word: string) => `${word} \\cite{key}.${bibliography()}`
    const { compile } = await open({
      "main.tex": article(
        "\\include{one}\\include{parts/two}",
        "\\usepackage{chapterbib}"
      ),
      "one.tex": chapter("One"),
      "parts/two.tex": chapter("Two"),
      "refs.bib": book("key", "Zebra"),
    })
    const first = await compile()
    expect(first.shown).toContain("One[1]")
    expect(first.shown).toContain("Two[1]")
    expect(first.shown.match(/Zebra/g)).toHaveLength(2)
    expect(first.messages).toEqual([])
    const next = await compile({ "refs.bib": book("key", "Horse") })
    expect(next.shown.match(/Horse/g)).toHaveLength(2)
    expect(next.shown).not.toContain("Zebra")
  })

  test.concurrent(
    "of sections do too, also if there are more than one run can make",
    async ({ open }) => {
      const section =
        "\\begin{refsection}S \\cite{key}.\\printbibliography\\end{refsection}\n\n"
      const { compile } = await open({
        "main.tex": article(
          section.repeat(17),
          "\\usepackage[backend=bibtex]{biblatex}\\addbibresource{refs.bib}"
        ),
        "refs.bib": book("key", "Zebra"),
        // From an earlier build elsewhere.
        "main1-blx.bib": book("old", "Old"),
      })
      const note = expect.stringContaining("Using fall-back bibtex backend")
      const first = await compile()
      expect(first.shown.match(/S\[1\]/g)).toHaveLength(17)
      expect(first.shown.match(/Zebra/g)).toHaveLength(17)
      expect(first.messages).toEqual([note])
      const next = await compile({ "refs.bib": book("key", "Horse") })
      expect(next.shown.match(/Horse/g)).toHaveLength(17)
      expect(next.messages).toEqual([note])
    }
  )
})

test("a citation, an index entry or a style typed into a paragraph", async ({
  open,
}) => {
  const main = (cite: string, entry: string, style: string, more = "") =>
    article(
      `Text \\cite{${cite}}\\index{${entry}} and more.${more}\n\n\\bibliographystyle{${style}}\n\\bibliography{refs}\n\\printindex`,
      "\\usepackage{imakeidx}\\makeindex"
    )
  const started = watchPrograms()
  const { compile } = await open({
    "main.tex": main("key", "Apple", "plain"),
    "refs.bib": book("key", "Zebra") + book("other", "Marble"),
  })
  await compile()
  expect(started.splice(0)).toEqual(["BibTeX", "MakeIndex"])

  const cited = await compile({
    "main.tex": main("key,other", "Apple", "plain"),
  })
  expect(cited.shown).toContain("Text[2,1]andmore.")
  expect(cited.shown).toContain("Marble")
  expect(started.splice(0)).toEqual(["BibTeX"])

  const indexed = await compile({
    "main.tex": main("key,other", "Pear", "plain"),
  })
  expect(indexed.shown).toContain("Pear,1")
  expect(started.splice(0)).toEqual(["MakeIndex"])

  const styled = await compile({
    "main.tex": main("key,other", "Pear", "alpha"),
  })
  expect(styled.shown).toContain("Text[Aut26b,Aut26a]")
  expect(started.splice(0)).toEqual(["BibTeX"])

  const typed = await compile({
    "main.tex": main("key,other", "Pear", "alpha", " Word."),
  })
  expect(typed.shown).toContain("andmore.Word.")
  expect(started).toEqual([])
})

test.concurrent("mistakes, and a .bbl of the project", async ({ open }) => {
  const main = (more = "", style = "\\bibliographystyle{plain}") =>
    article(`A \\cite{key}.${more}\n\n${style}\\bibliography{refs}`)
  const { compile } = await open({
    "main.tex": main(" \\undefinedthing"),
    "refs.bib": book("key", "Zebra"),
  })
  const mistake = await compile()
  expect(mistake.shown).toContain("A[1]")
  expect(mistake.shown).toContain("Zebra")
  expect(mistake.messages).toEqual(["main.tex:4 Undefined control sequence."])

  const unstyled = await compile({ "main.tex": main("", "") })
  expect(unstyled.ok).toBe(false)
  expect(unstyled.items).toContainEqual({
    severity: "error",
    message: "I found no \\bibstyle command",
    file: null,
    range: null,
    hints: [],
  })

  const shipped = await compile({
    "main.tex": main(),
    "refs.bib": null,
    "main.bbl":
      "\\begin{thebibliography}{1}\\bibitem{key} Shipped entry.\\end{thebibliography}",
  })
  expect(shipped.shown).toContain("A[1]")
  expect(shipped.shown).toContain("Shippedentry")
  expect(shipped.messages).toEqual([])
  // Then it is ours again.
  const made = await compile({ "refs.bib": book("key", "Horse") })
  expect(made.shown).toContain("Horse")
  expect(made.shown).not.toContain("Shipped")
})

test.concurrent("a .bbl that Biber made elsewhere", async ({ open }) => {
  const { compile } = await open(
    {
      "paper/main.tex": article(
        "A \\cite{key}.\\bibliographystyle{plain}\\bibliography{refs}"
      ),
      "paper/refs.bib": book("key", "Horse"),
    },
    "paper/main.tex"
  )
  expect((await compile()).shown).toContain("Horse")

  // BibTeX's own .bbl must not hide the one of the project.
  const { shown, messages } = await compile({
    "paper/main.tex": article(
      "A \\cite{key}.\\printbibliography",
      "\\usepackage{biblatex}\\addbibresource{refs.bib}"
    ),
    "paper/main.bbl": String.raw`% $ biblatex auxiliary file $
% $ biblatex bbl format version 3.3 $
\datalist[entry]{nty/global//global/global/global}
  \entry{key}{book}{}{}
    \field{sortinit}{A}
    \field{labeltitlesource}{title}
    \field{title}{Zebra}
  \endentry
\enddatalist
\endinput
`,
  })
  expect(shown).toContain("A[1]")
  expect(shown).toContain("Zebra")
  expect(messages.join("\n")).toContain("needs Biber")
})

test.concurrent("a run that stops at a missing file", async ({ open }) => {
  const { compile } = await open({
    "main.tex": article(
      "A \\cite{key}.\\bibliography{refs}\\input{gone}\\bibliographystyle{plain}"
    ),
    "refs.bib": book("key", "Zebra"),
  })
  const messages = (await compile()).messages.join("\n")
  expect(messages).toContain("gone.tex' not found")
  // It is there, but the run did not get to it.
  expect(messages).not.toContain("bibstyle")
})

test.concurrent("a change of the bibliography package", async ({ open }) => {
  const main = (options: string) =>
    article(
      "A \\cite{key}.\\printbibliography",
      `\\usepackage[${options}]{biblatex}\\addbibresource{refs.bib}`
    )
  const { compile } = await open({
    "main.tex": main(""),
    "refs.bib": book("key", "Zebra"),
  })
  const biber = await compile()
  expect(biber.messages.join("\n")).toContain("needs Biber")

  const bibtex = await compile({ "main.tex": main("backend=bibtex") })
  expect(bibtex.shown).toContain("A[1]")
  expect(bibtex.shown).toContain("Zebra")
  expect(bibtex.messages).toEqual([
    expect.stringContaining("Using fall-back bibtex backend"),
  ])

  // LaTeX does not know what biblatex wrote into the .aux file.
  const plain = await compile({
    "main.tex": article(`A \\cite{key}.${bibliography()}`),
  })
  expect(plain.shown).toContain("A[1]")
  expect(plain.messages).toEqual([])
})

test.concurrent("a .bbl that the document reads", async ({ open }) => {
  const { compile } = await open({
    "main.tex": article(`A \\cite{key}.\n\n${bibliography()}`),
    "refs.bib": book("key", "Zebra"),
  })
  expect((await compile()).shown).toContain("Zebra")
  const shipped = await compile({
    "main.tex": article("A \\cite{key}.\n\n\\input{main.bbl}"),
    "main.bbl":
      "\\begin{thebibliography}{1}\\bibitem{key} Shipped.\\end{thebibliography}",
  })
  expect(shipped.shown).toContain("Shipped")
  expect(shipped.messages).toEqual([])
})

test.concurrent(
  "an index without entries, and a folder named like an output",
  async ({ open }) => {
    const main = (word: string) =>
      article(
        `${word}\\printindex\\directlua{local file = io.open(status.output_directory .. "/data", "w") if file then file:close() end}`,
        "\\usepackage{imakeidx}\\makeindex"
      )
    const { compile } = await open({ "main.tex": main("One.") })
    const first = await compile()
    expect(first.messages).toEqual([])
    expect(first.ok).toBe(true)
    const next = await compile({
      "main.tex": main("Two."),
      "data/one.csv": "1",
    })
    expect(next.shown).toContain("Two.")
    expect(next.ok).toBe(true)
  }
)

test.concurrent(
  "tags of splitidx, and many auxiliary files",
  async ({ open }) => {
    const lua =
      "for i = 1, 1100 do io.open(status.output_directory .. '/x' .. i .. '.aux', 'w'):close() end"
    const { compile } = await open({
      "main.tex": article(
        "Text.\\sindex[früh]{Quartz}\\sindex[a.b]{Lost}\\sindex[two]{Granite}\\printindex[früh]\\printindex[two]",
        `\\usepackage{splitidx}\\makeindex\\newindex[Früh]{früh}\\newindex[Two]{two}\\newindex[Bad]{a.b}\\AtEndDocument{\\directlua{${lua}}}`
      ),
    })
    const { shown, messages } = await compile()
    expect(shown).toContain("Quartz")
    expect(shown).toContain("Granite")
    expect(messages).toEqual([
      "The index a.b was left out. Use only letters, digits, hyphens and underscores in its name.",
    ])
  }
)

test("a program that loads slowly, or not at first", async ({ open }) => {
  let change = (_: string) => "/nothing-here"
  const started = watchPrograms((url) => change(url))
  const main = (word: string) =>
    article(
      `${word}\\index{Apple}\n\n\\printindex`,
      "\\usepackage{imakeidx}\\makeindex"
    )
  const { compile } = await open({ "main.tex": main("One.") })
  const without = await compile()
  expect(without.messages).toContain(
    "LaTeX files could not be loaded. Check your connection and build again."
  )
  // While someone types, it is not tried again with each word.
  started.length = 0
  const typed = await compile({ "main.tex": main("Two.") })
  expect(typed.shown).toContain("Two.")
  expect(started).toEqual([])
  // Longer than the program itself may take.
  change = (url) => `/slow?${encodeURIComponent(url)}`
  const { shown, messages } = await compile()
  expect(shown).toContain("Apple,1")
  expect(messages).toEqual([])
})
