import { afterEach, expect, test } from "vitest"

import {
  countLeaks,
  inkOf,
  open,
  type Files,
  type TestSession,
} from "./setup.ts"
import { sampleFiles } from "./samples.ts"
import type { TestBitmap } from "./node-engine.ts"

afterEach(() => expect(countLeaks()).toBe(0))

const paragraph = "Words that fill a line and then another one. ".repeat(12)
const start: Files = {
  "main.tex": String.raw`\documentclass{article}
\usepackage{hyperref}
\newcommand{\product}{Unitex}
\begin{document}
\tableofcontents
\input{chapters/one}
\include{chapters/two words}
\input{chapters/三}
\bibliographystyle{alpha}
\bibliography{refs}
\end{document}
`,
  "chapters/one.tex": String.raw`\section{One}\label{one}
${paragraph}

See section~\ref{two} on page~\pageref{two} and \cite{knuth}.
`,
  "chapters/two words.tex": String.raw`\section{Two}\label{two}
${paragraph}

\product{} came after section~\ref{one}.
`,
  "chapters/三.tex": String.raw`\section{Three}\label{three}
${paragraph}
`,
  "refs.bib": `@book{knuth, author={Donald Knuth}, title={The TeXbook}, publisher={AW}, year=1984}
@book{lamport, author={Leslie Lamport}, title={LaTeX}, publisher={AW}, year=1994}
`,
}

/** One after the other in one session. `null` deletes a file. */
const edits: [string, (files: Files) => Record<string, string | null>][] = [
  [
    "text of an included file",
    (files) => replace(files, "chapters/one.tex", "Words", "New words"),
  ],
  [
    "a section, which moves the ones after it",
    (files) =>
      replace(
        files,
        "chapters/one.tex",
        "\\section{One}",
        "\\section{Zero}\n\\section{One}"
      ),
  ],
  [
    "the name of a label",
    (files) =>
      replace(
        files,
        "chapters/two words.tex",
        "\\label{two}",
        "\\label{second}"
      ),
  ],
  [
    "the reference to it",
    (files) => ({
      "chapters/one.tex": String(files["chapters/one.tex"]).replaceAll(
        "{two}",
        "{second}"
      ),
    }),
  ],
  [
    "a page more in the middle",
    (files) => replace(files, "chapters/one.tex", "See", "\\newpage\nSee"),
  ],
  [
    "another citation",
    (files) => replace(files, "chapters/one.tex", "{knuth}", "{knuth,lamport}"),
  ],
  [
    "the bibliography",
    (files) => replace(files, "refs.bib", "Leslie Lamport", "Ada Lovelace"),
  ],
  ["its style", (files) => replace(files, "main.tex", "{alpha}", "{plain}")],
  [
    "the preamble",
    (files) => replace(files, "main.tex", "{Unitex}", "{Something longer}"),
  ],
  [
    "a mistake",
    (files) => replace(files, "chapters/三.tex", "Words", "\\nosuch Words"),
  ],
  [
    "the mistake's correction",
    (files) => replace(files, "chapters/三.tex", "\\nosuch ", ""),
  ],
  [
    "a file that is deleted while it is used",
    () => ({ "chapters/三.tex": null }),
  ],
  [
    "the place that used it",
    (files) => replace(files, "main.tex", "\\input{chapters/三}\n", ""),
  ],
  [
    "a file that is renamed",
    (files) => ({
      "chapters/two words.tex": null,
      "chapters/zwei.tex": String(files["chapters/two words.tex"]),
      ...replace(files, "main.tex", "two words", "zwei"),
    }),
  ],
  [
    "a file that was missing",
    (files) =>
      replace(files, "main.tex", "\\include", "\\input{late}\n\\include"),
  ],
  ["and is there now", () => ({ "late.tex": "Late, but here.\n\n" })],
]

function replace(files: Files, path: string, from: string, to: string) {
  const text = String(files[path])
  if (!text.includes(from)) throw new Error(`${path} has no ${from}`)
  return { [path]: text.replace(from, () => to) }
}

const shown = async (session: TestSession) => {
  const pages = await session.draw()
  for (const page of pages) expect(page.isShown).toBe(true)
  return pages
}

/**
 * Runs all edits in one session, and compares it after each of them, or after
 * `every` of them, with a session that starts with the same files.
 */
async function check(every: number, viewport: { first: number; last: number }) {
  const files = { ...start }
  const kept = await open(files)
  await kept.compile({ viewport })
  // Slow enough to have a preview in the middle, where it is stopped.
  if (every > 1) kept.callMs = 2000
  for (const [i, [name, edit]] of edits.entries()) {
    const removed: string[] = []
    const changed: Files = {}
    for (const [path, text] of Object.entries(edit(files))) {
      if (text === null) {
        delete files[path]
        removed.push(path)
      } else files[path] = changed[path] = text
    }
    kept.update(changed, removed)
    if ((i + 1) % every !== 0) {
      // As the scheduler does when the user goes on typing.
      await kept.compile({ viewport }, ({ type }) => {
        if (type === "preview") kept.session.cancel()
      })
      continue
    }
    const after = await kept.compile({ viewport })
    const fresh = await open(files)
    const expected = await fresh.compile()
    expect(after.items, name).toEqual(expected.items)
    const isAborted = expected.previews.at(-1)!.pageCount === 0
    // A document that breaks off keeps the pages from before.
    if (!isAborted) expect(await shown(kept), name).toEqual(await shown(fresh))
  }
}

test("pages equal those of a fresh build after every edit", () =>
  check(1, { first: 0, last: 0 }))

test("also if compiles were stopped in between", () =>
  check(3, { first: 1, last: 1 }))

test("an image that changes", async () => {
  const text = String.raw`\documentclass{article}\usepackage{graphicx}\begin{document}\includegraphics[width=5cm]{a.png}\end{document}`
  const images = sampleFiles("latex-images")
  const png = Object.entries(images).find(([path]) => path.endsWith(".png"))![1]
  const session = await open({ "main.tex": text })
  const missing = await session.compile()
  expect(missing.last).toMatchObject({ ok: false })
  session.update({ "a.png": png })
  const build = await session.compile({ viewport: { first: 0, last: 0 } })
  expect(build.last).toMatchObject({ ok: true })
  const { bitmap } = session.pages[0]!.image!
  expect(inkOf((bitmap as TestBitmap).pixels)).toBeGreaterThan(0)
})
