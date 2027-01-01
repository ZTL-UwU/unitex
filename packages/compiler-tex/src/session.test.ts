// What a session shows after changes, against clean runs of the same files.
import type { Diagnostic } from "@unitex/compiler-api"
import { expect, test, vi } from "vitest"

import { article, follow, open } from "../test/clean-session.ts"
import type { Bench } from "../test/node-session.ts"
import { CheckpointRunner } from "./runner.ts"

test("an export that is cancelled leaves the PDF of the checkpoints", async () => {
  // The first page is only in the PDF, because a list has no operators for text.
  // It is also too long for the engine's buffer.
  const long =
    "\\pdfextension literal page{\\directlua{tex.sprint(string.rep('0 Tr 0 0 m 1 1 l n ', 9000))}}"
  const main = (last: string) =>
    article(
      `See \\ref{end} on page \\pageref{end}.${long}\\newpage\nTwo.${long}\\newpage\n` +
        `Three.\\newpage\n\n\\section{End}\\label{end}${last}`,
      "\\pdfvariable compresslevel=0 "
    )
  const bench = open({ "main.tex": main("One") })
  await follow(bench)
  expect(bench.viewer.pdf).not.toBeNull()
  let stopped = 0
  for (const turn of [3, 6, 12, 25, 50]) {
    bench.change({ "main.tex": main(`Edit ${turn}`) })
    bench.cancelAt(0)
    await bench.compile()
    expect(bench.viewer.end).toBe("cancelled")
    // It starts without auxiliary files, so its PDF is another one.
    bench.cancelAt(turn)
    await bench.session.export(() => false).catch(() => stopped++)
    bench.onTurn = () => {}
    await follow(bench)
  }
  expect(stopped).toBeGreaterThan(2)
}, 180_000)

test("a fatal error takes no later PDF away", async () => {
  const long =
    "\\pdfextension literal page{\\directlua{tex.sprint(string.rep('0 Tr 0 0 m 1 1 l n ', 9000))}}"
  const main = (first: string, last: string) =>
    article(
      `${first}${long}\\newpage Two.${long}\\newpage ${last}`,
      "\\pdfvariable compresslevel=0 "
    )
  const bench = open({ "main.tex": main("One", "Three") })
  await follow(bench)
  // In an export.
  bench.change({ "main.tex": main("One", "\\input{nowhere}") })
  bench.cancelAt(0)
  await bench.compile()
  bench.onTurn = () => {}
  expect((await bench.session.export(() => false)).data).toBeNull()
  await follow(bench, { "main.tex": main("One", "Four") })
  expect((await bench.session.export(() => false)).data).not.toBeNull()
  // In a compile.
  bench.change({ "main.tex": main("One", "\\input{nowhere}") })
  await bench.compile()
  expect(bench.viewer.errors).not.toEqual([])
  await follow(bench, { "main.tex": main("Other", "Five") })
}, 180_000)

test("a document lacks something as long as a page is blank or old", async () => {
  // Only the PDF has this text.
  const onlyPdf = (text: string) => `${text}\\pdfextension literal page{0 Tr}`
  const main = (first: string, last: string) =>
    article(
      `${first}\\newpage ` +
        Array.from({ length: 23 }, (_, i) => `Page ${i}.\\newpage `).join("") +
        last
    )
  const bench = open({ "main.tex": main(onlyPdf("One"), "\\input{nowhere}") })
  await bench.compile()
  const { viewer } = bench
  const first = () => viewer.pages.get(0)!
  expect(viewer.end).toBe("done")
  expect(viewer.pages.size).toBeGreaterThan(20)
  expect(first()).toMatchObject({ parts: [], pdf: null })
  expect(viewer.isIncomplete).toBe(true)
  // Nor does it become whole by a compile that has nothing to send.
  await bench.compile()
  expect(viewer.isIncomplete).toBe(true)

  await follow(bench, { "main.tex": main(onlyPdf("One"), "Last") })
  expect(first().pdf).not.toBeNull()
  // Without a new PDF, a page that is the same is still right in the last one.
  bench.change({ "main.tex": main(onlyPdf("One"), "\\input{nowhere}") })
  await bench.compile()
  expect(first().pdf).not.toBeNull()
  expect(viewer.isIncomplete).toBe(false)
  // One that has changed stays as it was, and this is known.
  bench.change({ "main.tex": main(onlyPdf("Two"), "\\input{nowhere}") })
  await bench.compile()
  expect(first().pdf).not.toBeNull()
  expect(viewer.isIncomplete).toBe(true)
  bench.change({ "main.tex": main("Three", "\\input{nowhere}") })
  await bench.compile()
  expect(first().pdf).toBeNull()
  expect(first().parts).toHaveLength(1)
  expect(viewer.isIncomplete).toBe(false)
  await follow(bench, { "main.tex": main(onlyPdf("One"), "Last") })
  // A changed font takes the page away. Then the PDF is the one from before.
  bench.change({
    "extra.map": "% New",
    "main.tex": main(onlyPdf("One"), "\\input{nowhere}"),
  })
  await bench.compile()
  expect(first().pdf).toBeNull()
  expect(viewer.isIncomplete).toBe(true)
  await follow(bench, { "main.tex": main(onlyPdf("One"), "Last") })
  expect(first().pdf).not.toBeNull()
}, 180_000)

test("a document that forgets our Lua modules still has its pages", async () => {
  const bench = open({
    "main.tex": article(
      "One\\newpage Two",
      '\\directlua{package.loaded["unitex.page-list"] = nil}'
    ),
  })
  await follow(bench)
  expect(bench.viewer.count).toBe(2)
  expect(bench.viewer.pdf).toBeNull()
}, 180_000)

const warn = (text: string) =>
  `\\GenericWarning{}{Package sample Warning: ${text}}`

/** Expects the same messages before and after the pages behind a stop are checked. */
async function compareMessages(bench: Bench, next: Record<string, string>) {
  const lists: Diagnostic[][] = []
  const take = vi.spyOn(bench.viewer, "take").mockImplementation((event) => {
    if (event.type === "diagnostics") lists.push(event.items)
  })
  bench.change(next)
  await bench.compile()
  take.mockRestore()
  expect(lists).toHaveLength(2)
  expect(lists[0]).toEqual(lists[1])
  return lists[1]!.map(({ message, file, range }) => [
    message.replace(/ on input line.*/, "").slice(0, 28),
    file?.in === "project" ? file.path : null,
    range?.line,
  ])
}

test("messages are the same while the pages behind a stop are checked", async () => {
  const part = (more = "") =>
    `${more}\n\nText ${warn("Same")}\\newpage More \\ref{no}\\newpage\n`
  const files = (first: string, more = "") => ({
    // Twice on the same line, and once before any page.
    "main.tex": `\\documentclass{article}\\begin{document}\n${warn("Both")}${first}\\newpage Two\\newpage\\input{one}\\input{two}${warn("Both")}End\\end{document}\n`,
    "one.tex": part(more),
    "two.tex": part(),
  })
  const bench = open(files("One"))
  await bench.compile()
  const all = (moved: number) => [
    ["Package sample Warning: Both", "main.tex", 2],
    ["Package sample Warning: Same", "one.tex", 3 + moved],
    ["LaTeX Warning: Reference `no", "one.tex", 3 + moved],
    ["Package sample Warning: Same", "two.tex", 3],
    ["LaTeX Warning: Reference `no", "two.tex", 3],
    ["LaTeX Warning: There were un", "main.tex", undefined],
  ]
  expect(await compareMessages(bench, files("Other"))).toEqual(all(0))
  // Now the stop is within the first of the two files.
  const moved = files("Other", "\n\nNew.")
  expect(await compareMessages(bench, moved)).toEqual(all(2))
}, 180_000)

test("a message behind a stop has the right file when there are very many", async () => {
  const many = Array.from({ length: 199 }, (_, i) => warn(`No. ${i}`)).join("")
  const files = (more: string) => ({
    "main.tex": article("\\input{one}\\newpage Two\\newpage\\input{two}"),
    "one.tex": `One\n\n${more}${many}\n`,
    "two.tex": `Text\n\n${warn("Same")}\n`,
  })
  const bench = open(files(warn("Same")))
  await bench.compile()
  const all = await compareMessages(bench, files(""))
  expect(all.filter(([message]) => /Same/.test(String(message)))).toEqual([
    ["Package sample Warning: Same", "two.tex", 3],
  ])
}, 180_000)

test("two files give the same message behind a stop", async () => {
  const same = "\\PackageWarningNoLine{sample}{Same}"
  const files = (first: string) => ({
    "main.tex": article(`\\input{one}${same}End`),
    "one.tex": `${first}\\typeout{flush}\\newpage Two\\newpage ${same}Three\n`,
  })
  const bench = open(files("One"))
  await bench.compile()
  expect(await compareMessages(bench, files("Other"))).toEqual([
    ["Package sample Warning: Same", "one.tex", undefined],
    ["Package sample Warning: Same", "main.tex", undefined],
  ])
}, 180_000)

test("files that nothing writes any more are gone", async () => {
  const asks = "\\IfFileExists{extra.dat}{Yes}{No}"
  const writes =
    "\\newwrite\\extra\\immediate\\openout\\extra=extra.dat \\immediate\\write\\extra{x}\\immediate\\closeout\\extra"
  const bench = open({ "main.tex": article(`${asks} ${writes}`) })
  await follow(bench)
  await follow(bench, { "main.tex": article(asks) })
}, 180_000)

test("chapters that are taken out leave nothing", async () => {
  const main = (only: string, both = "\\include{one}\\include{two}") =>
    article(`\\tableofcontents See \\ref{one}, \\ref{two}.${both}`, only)
  const bench = open({
    "main.tex": main(""),
    "one.tex": "\\section{One}\\label{one}Text.",
    "two.tex": "\\section{Two}\\label{two}Text.",
  })
  await follow(bench)
  await follow(bench, { "main.tex": main("\\includeonly{two}") })
  await follow(bench, { "main.tex": main("") })
  await follow(bench, { "main.tex": main("", "\\include{two}") })
}, 180_000)

test("filecontents writes again, with its present text", async () => {
  const main = (text: string, more = "") =>
    `\\begin{filecontents}{data.tex}\n${text}\n\\end{filecontents}\n` +
    article(`\\input{data}${more}`)
  const bench = open({ "main.tex": main("First") })
  await follow(bench)
  await follow(bench, { "main.tex": main("First", "More") })
  await follow(bench, { "main.tex": main("Second", "More") })
  // A run that does not end says nothing about what the document writes.
  bench.change({ "main.tex": main("Third", "\\input{nowhere}") })
  await bench.compile()
  expect(bench.viewer.errors).not.toEqual([])
  bench.change({ "main.tex": main("Third", "More and more") })
  bench.cancelAt(4)
  await bench.compile()
  await follow(bench)
}, 180_000)

test("what an old file has written goes away after it", async () => {
  const main = (text: string) =>
    `\\begin{filecontents}{part.tex}\n${text}\n\\end{filecontents}\n` +
    article("\\input{part}\\IfFileExists{sub.dat}{Yes}{No}")
  const writes =
    "\\newwrite\\sub\\immediate\\openout\\sub=sub.dat \\immediate\\write\\sub{x}\\immediate\\closeout\\sub"
  const bench = open({ "main.tex": main(writes) })
  await follow(bench)
  await follow(bench, { "main.tex": main("Nothing.") })
}, 180_000)

test("a database is read again after its error stopped the document", async () => {
  const refs = (title: string) =>
    `@book{key,author={Author},title={${title}},publisher={Press},year=2026}\n`
  const bench = open({
    "main.tex": article(
      "A \\cite{key}.\\bibliographystyle{plain}\\bibliography{refs}"
    ),
    "refs.bib": refs("{\\input{nowhere}}"),
  })
  await bench.compile()
  expect(bench.viewer.errors).not.toEqual([])
  await follow(bench, { "refs.bib": refs("Repaired") })
}, 180_000)

test("a document that breaks our own files can be corrected", async () => {
  const breaks = ["start.lua", "draft", "pages.lua", "page-list.lua"].map(
    (name) =>
      `local f = io.open("/unitex/${name}", "w") if f then f:write("error()") f:close() end `
  )
  const bench = open({ "main.tex": article("One") })
  await follow(bench)
  const lua = `\\directlua{${breaks.join("")}}`
  bench.change({ "main.tex": article("Two", lua) })
  await bench.compile()
  expect(bench.viewer.errors).not.toEqual([])
  await follow(bench, { "main.tex": article("Three") })
  // Now after the checkpoint behind the preamble, too.
  bench.change({ "main.tex": article(`Four\\newpage ${lua} Five`) })
  await bench.compile()
  await follow(bench, { "main.tex": article("Four\\newpage Six", "") })
}, 180_000)

test("a kept suffix waits for changes to counters, definitions and floats", async () => {
  const source = (n: number) =>
    article(
      String.raw`First.\newpage
Second.\newpage
\setcounter{example}{${n}}\def\later{Value ${n}}
\begin{figure}[t]Float ${n}.\end{figure}Body.\newpage
Fourth.\newpage
\arabic{example} and \later.\newpage
Sixth.\newpage
Last.`,
      "\\newcounter{example}"
    )
  const bench = open({ "main.tex": source(0) })
  await bench.compile()
  for (const n of [1, 2, 0]) {
    await follow(bench, { "main.tex": source(n) })
    const { last, differences } = bench.session.stats
    expect(last?.after).toBeGreaterThanOrEqual(5)
    expect(last?.kept).toBeGreaterThan(0)
    expect(differences).toBe(0)
  }
}, 180_000)

for (const [name, preamble, set, get] of [
  [
    "an integer array",
    "\\intarray_new:Nn \\g_my_intarray {5}",
    "\\intarray_gset:Nnn \\g_my_intarray {1} {42}",
    "\\intarray_item:Nn \\g_my_intarray {1}",
  ],
  [
    "a named PDF object",
    "",
    "\\__pdf_object_record:nN{key}42~",
    "\\__pdf_object_retrieve:n{key}",
  ],
  [
    "an indexed PDF object",
    "",
    "\\__pdf_object_record:nnN{key}{2}42~",
    "\\__pdf_object_retrieve:nn{key}{2}",
  ],
] as const) {
  test(`compares ${name} before retaining a later page`, async () => {
    const expl = (code: string) => `\\ExplSyntaxOn${code}\\ExplSyntaxOff`
    const main = article(
      `One. ${expl(set)}\\newpage\nTwo.\\newpage\nThree. ${expl(get)}.`,
      expl(preamble)
    )
    const bench = open({ "main.tex": main })
    await bench.compile()
    const changed = main.replace("42", "99")
    await follow(bench, { "main.tex": changed })
    expect(bench.session.stats.differences).toBe(0)
    expect(bench.session.stats.stops).toBe(0)
    await follow(bench, { "main.tex": changed.replace("One.", "Edited.") })
    expect(bench.session.stats.stops).toBe(1)
  }, 30000)
}

test("hyphenation and links to the next page let a run stop early", async () => {
  const next = `\\pdfextension startlink user{/Subtype/Link/A<</S/Named/N/NextPage>>}Next\\pdfextension endlink`
  const main = (word: string, exception: string) =>
    article(
      `${word}. \\hyphenation{${exception}}${next}\\newpage\nSecond. ${next}\\newpage\n` +
        `\\parbox{1mm}{\\hspace{0pt}unitex}\\newpage\nLast.`
    )
  const bench = open({ "main.tex": main("One", "uni-tex") })
  await bench.compile()
  await follow(bench, { "main.tex": main("Two", "uni-tex") })
  expect(bench.session.stats.last?.after).toBeLessThan(3)
  // The third page has to be typeset again, so the run can't stop before it.
  await follow(bench, { "main.tex": main("Two", "u-nitex") })
  expect(bench.session.stats.last?.after ?? 3).toBeGreaterThan(2)
  expect(bench.session.stats.differences).toBe(0)
}, 60_000)

test("bold text, lists and headings let a run stop before pages of prose", async () => {
  const prose = (page: string) => `${page} ${"Only words here. ".repeat(40)}`
  const main = (text: string) =>
    article(
      `\\textbf{Bold}\\begin{itemize}\\item One\\end{itemize}\\section*{Heading}\\newpage\n` +
        `${text}\\newpage\n` +
        ["Third.", "Fourth.", "Fifth."].map(prose).join("\\newpage\n")
    )
  const bench = open({ "main.tex": main("Second.") })
  await bench.compile()
  for (const text of [
    "\\textbf{Second.}",
    "\\begin{itemize}\\item Second.\\end{itemize}",
    "\\section*{Second.}",
    "Second.",
  ]) {
    await follow(bench, { "main.tex": main(text) })
    expect(bench.session.stats.last?.after, text).toBeLessThan(5)
  }
  expect(bench.session.stats.differences).toBe(0)
}, 90_000)

for (const phase of ["stop", "interruption"] as const) {
  test(`files added, renamed and deleted after a live ${phase}`, async () => {
    const main = (word: string) =>
      article(`${word}.\\newpage
Second.\\newpage
Third.\\newpage
\\IfFileExists{extra.tex}{\\input{extra.tex}}{No extra.}
\\IfFileExists{moved.tex}{\\input{moved.tex}}{No moved.}
\\newpage End.`)
    const bench = open({ "main.tex": main("Start") })
    await bench.compile()
    let next = 0
    const changes: Record<string, string | null>[] = [
      { "extra.tex": "Present." },
      { "extra.tex": null, "moved.tex": "Present." },
      { "moved.tex": null },
    ]
    for (const change of changes) {
      const before = bench.session.stats.stops
      bench.change({ "main.tex": main("Word " + ++next) })
      bench.onTurn = () => {
        if (phase === "interruption" || bench.session.stats.stops > before)
          bench.session.cancel()
      }
      await bench.compile()
      bench.onTurn = () => {}
      expect(bench.viewer.end).toBe("cancelled")
      expect(bench.session.stats.stops).toBe(before + Number(phase === "stop"))
      await follow(bench, change)
      expect(bench.session.stats.differences).toBe(0)
    }
  }, 90000)
}

test("edits still stop early after a run from the first checkpoint", async () => {
  const main = (word: string) =>
    article(`${word}.\\newpage\nSecond.\\newpage\nThird.`)
  const bench = open({ "main.tex": main("One") })
  await bench.compile()
  // As when the others had no room.
  const { getTimeline } = CheckpointRunner.prototype
  const timeline = vi
    .spyOn(CheckpointRunner.prototype, "getTimeline")
    .mockImplementation(function (this: CheckpointRunner) {
      return getTimeline.call(this).slice(0, 1)
    })
  await follow(bench, { "main.tex": main("Two") })
  timeline.mockRestore()
  const before = bench.session.stats.stops
  await follow(bench, { "main.tex": main("Three") })
  expect(bench.session.stats.stops).toBe(before + 1)
  expect(bench.session.stats.differences).toBe(0)
}, 90_000)

test("an integer array can converge after a write in a shipout hook", async () => {
  const main = article(
    String.raw`One. \ExplSyntaxOn
\AddToHookNext{shipout/after}{\intarray_gset:Nnn \g_example_intarray {1} {42}}
\ExplSyntaxOff\newpage
Two.\newpage
Three. \ExplSyntaxOn
\intarray_item:Nn \g_example_intarray {1}
\intarray_gzero:N \g_example_intarray
\ExplSyntaxOff\newpage
Four.\newpage
Five.`,
    String.raw`\ExplSyntaxOn\intarray_new:Nn \g_example_intarray {5}\ExplSyntaxOff`
  )
  const bench = open({ "main.tex": main })
  await bench.compile()
  await follow(bench, { "main.tex": main.replace("42", "99") })
  const { last, differences } = bench.session.stats
  expect(differences).toBe(0)
  expect(last?.after).toBeGreaterThanOrEqual(3)
  expect(last?.kept).toBeGreaterThan(0)
}, 30000)

test("a file that Lua leaves open is read as a whole", async () => {
  const read = "\\directlua{local f=io.open('s/x.tex') tex.print(f:read('*a'))}"
  const main = (word: string) =>
    article(`\\input{a}${read}\\newpage ${word}.\\newpage Last.`)
  const bench = open({
    "main.tex": main("One"),
    "s/x.tex": "Read.",
    "a.tex": "A.",
  })
  await follow(bench)
  await follow(bench, { "main.tex": main("Two") })
  await follow(bench, { "s/x.tex": "Again." })
  await follow(bench, { "a.tex": "B." })
}, 60_000)
