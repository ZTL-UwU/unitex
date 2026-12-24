import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, test } from "vitest"

import { TestProject, type Files } from "./ask.ts"

const wrap = (body: string, preamble = "\\usepackage{amsmath,graphicx}") =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`

/** The first items for `body`, in an article. */
const first = async (body: string, count = 1, project = new TestProject()) =>
  (await project.labels(wrap(body)))?.slice(0, count) ?? null
/** What the body is after the best item, or the named one. */
async function accept(
  body: string,
  label?: string,
  project = new TestProject()
) {
  const [start, end] = wrap("|").split("|") as [string, string]
  const text = await project.accept(wrap(body), label)
  expect(text.startsWith(start)).toBe(true)
  return text.slice(start.length, text.length - end.length)
}

describe("commands", () => {
  test.each([
    ["\\|", "\\begin"],
    ["\\sec|", "\\section"],
    ["\\se|", "\\section"],
    ["\\b|", "\\begin"],
    ["\\te|", "\\textbf"],
    ["\\it|", "\\item"],
    ["\\inc|", "\\includegraphics"],
    ["\\ci|", "\\cite"],
    ["\\r|", "\\ref"],
    ["\\e|", "\\emph"],
    ["\\cap|", "\\caption"],
    ["\\par|", "\\par"],
    ["\\new|", "\\newpage"],
    ["$\\a|$", "\\alpha"],
    ["$\\in|$", "\\in"],
    ["$\\inf|$", "\\infty"],
    ["$\\lef|$", "\\left("],
    ["$\\f|$", "\\frac"],
    ["$\\s|$", "\\sqrt"],
    ["$\\sec|$", "\\sec"],
    ["\\begin{align}\n\\l|\n\\end{align}", "\\lim"],
    ["\\[ \\b|", "\\bar"],
    ["$\\text{\\em|}$", "\\emph"],
    ["Costs 5\\% \\sec|", "\\section"],
    ["\\\\\\sec|", "\\section"],
  ])("%s starts with %s", async (text, label) => {
    // `\begin` stands above all others as long as it fits.
    const list = (await first(text, 2))!
    expect(list.find((item) => item !== "\\begin") ?? "\\begin").toBe(
      label === "\\begin" ? list[1] : label
    )
    if (label === "\\begin") expect(list[0]).toBe("\\begin")
  })

  test.each([
    ["\\sec|", "\\section{|}"],
    ["\\sec|{Title}", "\\section|{Title}"],
    ["\\sec|tion{Title}", "\\section|{Title}"],
    ["\\fra|", undefined],
    ["$\\fra|x$", "$\\frac{|}{}x$"],
    ["$\\alp|_i$", "$\\alpha|_i$"],
    ["\\ite|", "\\item |"],
    ["\\centeri|", "\\centering|"],
    ["\\newcom|", "\\newcommand{\\|}{}"],
    ["$\\underb|$", "$\\underbrace{|}_{}$"],
    ["\\[|]", "\\[\n\t|\n\\]"],
    ["\\[|", "\\[\n\t|\n\\]"],
    ["\\(|)", "\\(|\\)"],
    ["\\beg|", "\\begin{|}"],
  ])("%s becomes %s", async (before, after) => {
    if (after) expect(await accept(before)).toBe(after)
  })

  test("have a description and arguments", async () => {
    const [frac] = (await new TestProject().list(wrap("$\\frac|$")))!
    expect(frac).toMatchObject({
      labelDetail: "{numerator}{denominator}",
      hint: undefined,
    })
    expect(frac!.documentation).toContain("Fraction")
    const [alpha] = (await new TestProject().list(wrap("$\\alph|$")))!
    expect(alpha).toMatchObject({ label: "\\alpha", hint: "α", kind: "symbol" })
  })

  test("of packages that are not loaded come last and say so", async () => {
    const project = new TestProject()
    const list = (await project.list(wrap("\\cr|")))!
    expect(list.at(-1)!.documentation).toContain("\\usepackage{cleveref}")
    const loaded = await project.list(wrap("\\cr|", "\\usepackage{cleveref}"))
    expect(loaded![0]).toMatchObject({ label: "\\cref", hint: "cleveref" })
    expect(loaded![0]!.documentation).not.toContain("Needs")
  })

  test("of the project come from every file, with their arguments", async () => {
    const project = new TestProject({
      "estuary.sty":
        "\\newcommand{\\salinity}[2][x]{S}\n\\def\\est@inner{}\n\\newcommand\\sect{}",
    })
    const list = await project.list(wrap("\\sali|"))
    expect(list).toMatchObject([
      { label: "\\salinity", labelDetail: "{}", hint: "estuary.sty" },
    ])
    expect(await accept("\\sali|", undefined, project)).toBe("\\salinity{|}")
    expect(await project.labels(wrap("\\est|"))).toEqual([])
    expect(await project.labels("\\est|", "other.sty")).toEqual(["\\est@inner"])
  })

  test("of the engine do not replace better ones", async () => {
    const project = new TestProject()
    const command = (name: string, args = 0, optionalFirst = false) => ({
      name,
      args,
      optionalFirst,
    })
    project.engine = [
      command("section"),
      command("chemfig", 2, true),
      command("tabular"),
      command("endtabular"),
      command("XeTeXcharclass"),
      command("IfClassLoadedTF"),
      command("cref", 1),
      command("inner@part"),
      command("it"),
      command("relax"),
    ]
    const list = (await project.list(wrap("\\sectio|")))!
    expect(list.filter(({ label }) => label === "\\section")).toHaveLength(1)
    expect(list[0]!.documentation).toContain("heading")
    expect(await accept("\\sectio|", undefined, project)).toBe("\\section{|}")
    // Monaco prefers what is typed in full, but this is on its way to \\item.
    const typed = async (text: string) => (await project.labels(wrap(text)))![0]
    expect(await typed("\\it|")).toBe("\\item")
    expect(await typed("\\relax|")).toBe("\\relax")
    expect(await accept("\\chem|", undefined, project)).toBe("\\chemfig{|}")
    for (const hidden of [
      "\\tabula|",
      "\\endtab|",
      "\\XeT|",
      "\\IfCl|",
      "\\inner|",
    ]) {
      const shown = (await project.labels(wrap(hidden)))!
      expect(shown.filter((label) => label !== "\\tabularnewline")).toEqual([])
    }
    // The class can load a package that no text names.
    const [cref] = (await project.list(wrap("\\cre|")))!
    expect(cref!.label).toBe("\\cref")
    expect(cref!.documentation).not.toContain("Needs")
  })

  test("are not offered where a new one gets its name", async () => {
    for (const text of [
      "\\newcommand{\\fo|}",
      "\\newcommand\\fo|",
      "\\def\\fo|",
    ]) {
      expect(await first(text), text).toBeNull()
    }
    expect(await accept("\\renewcommand{\\captio|}{x}")).toBe(
      "\\renewcommand{\\caption|}{x}"
    )
  })

  test("units come first where a unit belongs", async () => {
    const project = new TestProject()
    const text = wrap("\\qty{5}{\\me|}", "\\usepackage{siunitx}")
    expect(await project.list(text)).toMatchObject([
      { label: "\\metre", hint: "m" },
      { label: "\\mega" },
      {},
      {},
    ])
  })
})

describe("nothing is offered", () => {
  test.each([
    ["in prose", "We measured the sal|"],
    ["at the start of a line", "W|"],
    ["in a comment", "% \\sec|"],
    ["in a comment behind text", "Text % see \\ref{|}"],
    ["behind two backslashes", "a \\\\sec|"],
    ["in maths behind two backslashes", "$a \\\\alp|$"],
    ["in \\verb", "\\verb|"],
    ["in a verbatim environment", "\\begin{verbatim}\n\\sec|\n\\end{verbatim}"],
    [
      "in a listing",
      "\\begin{lstlisting}[language=C]\n\\ref{|}\n\\end{lstlisting}",
    ],
    ["in a listing without an end", "\\begin{lstlisting}\n\\sec|"],
    ["in the text of a heading", "\\section{Intr|}"],
    ["in braces of no command", "{a|}"],
    ["behind an escaped brace", "\\cite\\{a|"],
  ])("%s", async (_, text) => {
    const marked = text === "\\verb|" ? "\\verb+\\sec|+" : text
    expect(await first(marked)).toBeNull()
  })

  test("in a file that the project does not have", async () => {
    const project = new TestProject()
    const place = project.place(wrap("\\sec|"))
    delete project.files["main.tex"]
    const signal = new AbortController().signal
    expect(
      await project.language.services[0]!.complete!(place, signal)
    ).toBeNull()
  })

  test("and prose does not read the file", async () => {
    const project = new TestProject()
    const place = project.place(wrap("We measured, as (a) said, s|"))
    place.text = () => {
      throw new Error("Read")
    }
    const signal = new AbortController().signal
    expect(
      await project.language.services[0]!.complete!(place, signal)
    ).toBeNull()
  })
})

describe("environments", () => {
  test.each([
    ["\\begin{ite|}", "\\begin{itemize}\n\t\\item |\n\\end{itemize}"],
    ["\\begin{ite|", "\\begin{itemize}\n\t\\item |\n\\end{itemize}"],
    ["\\begin{equ|}", "\\begin{equation}\n\t|\n\\end{equation}"],
    ["\\begin{tabu|}", "\\begin{tabular}{|}\n\t\n\\end{tabular}"],
    [
      "\\begin{fig|}",
      "\\begin{figure}[htbp]\n\t\\centering\n\t\\includegraphics[width=0.8\\linewidth]{|}\n\t\\caption{}\n\t\\label{fig:}\n\\end{figure}",
    ],
    // Its name is being changed, so there is an end.
    [
      "\\begin{ite|}\n\\item a\n\\end{itemize}",
      "\\begin{itemize}|\n\\item a\n\\end{itemize}",
    ],
    [
      "\\begin{enu|mi}\n\\item a\n\\end{itemize}",
      "\\begin{enumerate}|\n\\item a\n\\end{itemize}",
    ],
    // The end belongs to the one around it.
    [
      "\\begin{itemize}\n\\begin{ite|}\n\\end{itemize}",
      "\\begin{itemize}\n\\begin{itemize}\n\t\\item |\n\\end{itemize}\n\\end{itemize}",
    ],
    [
      "\\begin{itemize}\n\\begin{ite|}\n\\end{itemize}\n\\end{itemize}",
      "\\begin{itemize}\n\\begin{itemize}|\n\\end{itemize}\n\\end{itemize}",
    ],
  ])("%s", async (before, after) => {
    expect(await accept(before)).toBe(after)
  })

  test("of the project and of packages", async () => {
    const project = new TestProject({
      "own.sty": "\\newtheorem{lemma}{Lemma}\n\\newenvironment{note}[1]{}{}",
    })
    expect(await accept("\\begin{lem|}", undefined, project)).toBe(
      "\\begin{lemma}\n\t|\n\\end{lemma}"
    )
    expect(await accept("\\begin{not|}", undefined, project)).toBe(
      "\\begin{note}{|}\n\t\n\\end{note}"
    )
    const [frame] = (await project.list(wrap("\\begin{fram|}")))!
    expect(frame).toMatchObject({ label: "frame", hint: "beamer" })
    expect(frame!.documentation).toContain("Needs")
  })

  test("\\end closes the one that is open", async () => {
    const open = "\\begin{table}\n\\begin{tabular}{l}\na\n"
    expect(await first(`${open}\\end{|}`, 9)).toEqual([
      "tabular",
      "table",
      "document",
    ])
    expect(await accept(`${open}\\end{|}`)).toBe(`${open}\\end{tabular}|`)
    expect(await accept(`${open}\\en|`)).toBe(`${open}\\end{tabular}|`)
    // Everything has its end.
    const closed = `${open}\\|\n\\end{tabular}\n\\end{table}`
    expect(await first(closed, 2000)).not.toContain("\\end{tabular}")
  })
})

describe("arguments", () => {
  const files: Files = {
    "chapters/methods.tex":
      "\\section{Methods}\\label{sec:methods}\n\\begin{figure}\\caption{Salinity over time}\\label{fig:sal}\\end{figure}",
    "chapters/results.tex": "\\input{chapters/methods}",
    "references.bib": String.raw`
@book{knuth1984, author = {Donald E. Knuth}, title = {The {\TeX}book}, year = 1984}
@article{x17, author = {M{\"u}ller, Jana and Doe, Jo}, title = {Turbulent mixing}, year = 2017}`,
    "figures/map.png": null,
    "figures/plot.pdf": null,
    "code/run.py": "print()",
    "own.sty": "",
    "thesis.cls": "",
  }
  const project = () => new TestProject({ ...files })

  test("references are labels, found by what they stand for", async () => {
    for (const command of [
      "ref",
      "eqref",
      "autoref",
      "cref",
      "pageref",
      "Cref*",
    ]) {
      const list = await project().list(wrap(`\\${command}{|}`))
      expect(list, command).toMatchObject([
        { label: "sec:methods", hint: "Methods" },
        { label: "fig:sal", hint: "Salinity over time" },
      ])
    }
    expect(await accept("\\ref{sali|}", undefined, project())).toBe(
      "\\ref{fig:sal|}"
    )
    expect(
      await accept("\\cref{sec:methods, fig:|x}", undefined, project())
    ).toBe("\\cref{sec:methods, fig:sal|}")
    expect(await first("\\hyperref[se|]{text}", 1, project())).toEqual([
      "sec:methods",
    ])
  })

  test("citations are found by key, author, year and title", async () => {
    for (const typed of ["x1", "mull", "doe", "2017", "turb"]) {
      expect(await first(`\\cite{${typed}|}`, 9, project()), typed).toEqual([
        "x17",
      ])
    }
    const [item] = (await project().list(wrap("\\cite{x|}")))!
    expect(item).toMatchObject({
      hint: "Müller and Doe 2017: Turbulent mixing",
    })
    for (const command of [
      "citet[p. 5]",
      "citep[see][p.~5]",
      "parencite",
      "textcite",
      "autocite",
      "citeauthor",
      "nocite",
    ]) {
      expect(
        await first(`\\${command}{|}`, 9, project()),
        command
      ).toHaveLength(2)
    }
    expect(await accept("\\cite{x17,knu|}", undefined, project())).toBe(
      "\\cite{x17,knuth1984|}"
    )
    expect(await accept("\\cite{knu|, x17}", undefined, project())).toBe(
      "\\cite{knuth1984|, x17}"
    )
    // On a line of its own.
    expect(await accept("\\cite{x17,\n  knu|}", undefined, project())).toBe(
      "\\cite{x17,\n  knuth1984|}"
    )
  })

  test("files are of the right kind and have the names that LaTeX wants", async () => {
    const of = (text: string) => first(text, 9, project())
    // What another file has already comes last.
    expect(await of("\\input{|}")).toEqual([
      "chapters/results",
      "chapters/methods",
    ])
    expect(await of("\\include{chapters/m|}")).toEqual(["chapters/methods"])
    expect(await of("\\includegraphics[width=2cm]{|}")).toEqual([
      "figures/map.png",
      "figures/plot.pdf",
    ])
    expect(
      await of("\\graphicspath{{figures/}}\n\\includegraphics{|}")
    ).toEqual(["map.png", "plot.pdf"])
    expect(await of("\\bibliography{|}")).toEqual(["references"])
    expect(await of("\\addbibresource{|}")).toEqual(["references.bib"])
    expect(await of("\\lstinputlisting{|}")).toEqual(["code/run.py"])
    expect(await accept("\\input{cha|pters/x.tex}", undefined, project())).toBe(
      "\\input{chapters/results|}"
    )
  })

  test("packages, classes and their options", async () => {
    const ask = async (text: string) =>
      (await project().labels(text))?.slice(0, 2) ?? null
    expect(await ask("\\usepackage{ams|}")).toEqual(["amsmath", "amssymb"])
    expect(await ask("\\usepackage{o|}")).toEqual(["own", "orcidlink"])
    expect(await ask("\\documentclass{|}")).toEqual(["thesis", "article"])
    expect(await ask("\\usepackage[mar|]{geometry}")).toEqual(["margin"])
    expect(await ask("\\usepackage[margin=2cm, |]{geometry}")).not.toContain(
      "margin"
    )
    expect(await ask("\\documentclass[12|]{article}")).toEqual(["12pt"])
    expect(await ask("\\begin{figure}[h|]")).toEqual(["h", "htbp"])
    expect(await ask("\\includegraphics[wi|]{x}")).toEqual(["width"])
    expect(await ask("\\usetikzlibrary{calc,pos|}")).toEqual(["positioning"])
    expect(await ask("\\bibliographystyle{pl|}")).toEqual(["plain", "plainnat"])
    expect(await ask("\\textcolor{re|}{x}")).toEqual(["red"])
  })

  test("a new label can have the name that a reference waits for", async () => {
    expect(await first("\\ref{eq:new} \\label{|}", 9, project())).toEqual([
      "eq:new",
    ])
  })
})

test("follows edits, renames and deletions", async () => {
  const project = new TestProject({ "a.tex": "\\label{one}" })
  const labels = () => first("\\ref{|}", 9, project)
  const inputs = () => first("\\input{|}", 9, project)
  expect(await labels()).toEqual(["one"])
  project.files["a.tex"] = "\\label{two}"
  expect(await labels()).toEqual(["two"])
  project.files["b.tex"] = project.files["a.tex"]
  delete project.files["a.tex"]
  expect(await labels()).toEqual(["two"])
  expect(await inputs()).toEqual(["b"])
  delete project.files["b.tex"]
  expect(await labels()).toBeNull()
})

describe("BibTeX", () => {
  const ask = (text: string, files: Files = {}) =>
    new TestProject({ "main.tex": "\\cite{new, old}", ...files }).labels(
      text,
      "refs.bib"
    )
  const accept = (text: string) =>
    new TestProject().accept(text, undefined, "refs.bib")

  test("kinds of entries bring their fields", async () => {
    expect((await ask("@|"))!.slice(0, 2)).toEqual(["@article", "@book"])
    expect(await accept("@boo|")).toBe(
      "@book{|,\n\tauthor = {},\n\ttitle = {},\n\tpublisher = {},\n\tyear = {},\n}"
    )
    expect(await accept("@art|{x,}")).toBe("@article|{x,}")
  })

  test("fields, without those that are there", async () => {
    const entry = "@article{x,\n  author = {A, B},\n  |\n  title = {T},\n}"
    const list = (await ask(entry))!
    expect(list.slice(0, 2)).toEqual(["journal", "year"])
    expect(list).not.toContain("title")
    expect(await accept("@article{x,\n  jour|\n}")).toBe(
      "@article{x,\n  journal = {|},\n}"
    )
    expect(await accept("@article{x,\n  jour| = {X}\n}")).toBe(
      "@article{x,\n  journal| = {X}\n}"
    )
  })

  test("nothing in values and between entries", async () => {
    for (const text of [
      "@article{x,\n  title = {A new|}\n}",
      "@article{x,\n  title = {A,\n  new|}\n}",
      '@article{x,\n  title = "A,\n  new|"\n}',
      "@article{x,\n  year = 1980\n}\n\nnew|",
      "new|",
    ]) {
      expect(await ask(text), text).toBeNull()
    }
  })

  test("keys that the text cites", async () => {
    expect(await ask("@book{old, title={x}}\n@article{|")).toEqual(["new"])
  })
})

describe("explanations", () => {
  const files: Files = {
    "a.tex":
      "\n\\section{S}\\label{sec:s}\n\\newcommand{\\mine}[1]{x`y`}\n\\begin{figure}\\caption{A [link](http://evil.example) <b>}\\label{fig:a}\\end{figure}",
    "r.bib": "@book{k, author={Knuth, Donald}, title={The *book*}, year=1984}",
  }
  const explain = (text: string) =>
    new TestProject({ ...files }).explain(wrap(text))

  test("say where labels are and what sources are", async () => {
    expect(await explain("\\ref{sec|:s}")).toEqual([
      "Section: S",
      "a\\.tex\\, line 2",
    ])
    expect(await explain("\\cite{x,k|}")).toEqual([
      "**The \\*book\\***\n\nKnuth\\, Donald\n\n1984",
    ])
    expect(await explain("\\cite{unknown|}")).toEqual([
      "No source has this key\\.",
    ])
    expect((await explain("\\sec|tion{x}"))![0]).toContain("Numbered heading")
    expect(await explain("\\mi|ne{x}")).toEqual([
      "`` \\newcommand{\\mine}[1]{x`y`} ``",
      "a\\.tex\\, line 3",
    ])
    expect(await explain("\\begin{ali|gn}")).toEqual([
      "Numbered formulas\\, aligned at \\&",
    ])
  })

  test("escape Markdown that strangers wrote", async () => {
    expect((await explain("\\ref{fig:a|}"))![0]).toBe(
      "Figure: A \\[link\\]\\(http\\:\\/\\/evil\\.example\\) \\<b\\>"
    )
  })

  test("nothing for prose, comments and headings", async () => {
    for (const text of ["Some wo|rds", "% \\ref{sec:s|}", "\\section{S|}"]) {
      expect(await explain(text), text).toBeNull()
    }
  })
})

// The list that L1 to L3 are measured by, for the projects in `samples/`.
describe("sample projects", () => {
  const root = join(import.meta.dirname, "../../../samples")
  function sample(name: string): TestProject {
    const base = join(root, name)
    const files = readdirSync(base, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name)
        const isText = /\.(?:tex|bib|sty|cls)$/.test(path)
        return [
          path.slice(base.length + 1),
          isText ? readFileSync(path, "utf8") : null,
        ] as const
      })
    return new TestProject(Object.fromEntries(files))
  }

  test.each([
    [
      "latex-article",
      "\\ref{|}",
      ["sec:intro", "eq:series", "sec:results", "tab:values"],
    ],
    ["latex-article", "\\eqref{seri|}", ["eq:series"]],
    ["latex-article", "\\be|", ["\\begin"]],
    [
      "latex-article",
      "\\begin{al|}",
      ["align", "align*", "aligned", "alignat"],
    ],
    ["latex-article", "\\bibliography{|}", null],
    ["latex-bibliography-biber", "\\cite{alp|}", ["alpha2024"]],
    ["latex-bibliography-biber", "\\cite{coll|}", ["beta2025"]],
    ["latex-bibliography-biber", "\\cite{2025|}", ["beta2025"]],
    ["latex-bibliography-biber", "\\textc|", ["\\textcite", "\\textcopyright"]],
    ["latex-bibliography-biber", "\\addbibresource{|}", ["refs.bib"]],
    ["latex-bibliography-bibtex", "\\bibliography{|}", ["refs"]],
    [
      "latex-multi-file",
      "\\input{|}",
      ["chapters/details", "chapters/intro", "chapters/methods"],
    ],
    [
      "latex-images",
      "\\includegraphics{|}",
      ["assets/diagram.pdf", "assets/grid.png"],
    ],
  ] as const)("%s: %s", async (name, typed, expected) => {
    const project = sample(name)
    // Its own bars would look like the caret.
    const text = project.files["main.tex"]!.replaceAll("|", "I")
    // Where people write: before the document ends.
    const end = text.lastIndexOf("\\end{document}")
    const list = await project.labels(
      `${text.slice(0, end)}${typed}\n${text.slice(end)}`
    )
    const count = expected?.length || 9
    const found = list?.slice(0, count).sort() ?? null
    expect(found).toEqual(expected && [...expected].sort())
  })
})
