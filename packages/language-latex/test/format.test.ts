import type { ProjectPath } from "@unitex/project-model"
import { readFile } from "node:fs/promises"
import { beforeAll, expect, test, vi } from "vitest"

import { TestProject } from "./ask.ts"

const wasm = new URL("../node_modules/tex-fmt/tex_fmt_bg.wasm", import.meta.url)
beforeAll(() => {
  const fetch = vi.fn(async () => new Response(await readFile(wasm)))
  // The connection comes back after the first try.
  fetch.mockRejectedValueOnce(new Error("Offline"))
  vi.stubGlobal("fetch", fetch)
  return () => vi.unstubAllGlobals()
})

test("loads again after a failure", async () => {
  await expect(format("a\n")).rejects.toThrow("Offline")
  expect(await format("a\n")).toBe("a\n")
})

async function format(text: string, path = "main.tex", files = {}) {
  const { language } = new TestProject({ ...files, [path]: text })
  const id = path.endsWith(".bib") ? "bibtex" : "latex"
  const service = language.services.find((s) => s.language === id)!
  const file = { path: path as ProjectPath, text }
  const result = await service.format!(file, new AbortController().signal)
  const again = { ...file, text: result! }
  expect(await service.format!(again, new AbortController().signal)).toBe(
    result
  )
  return result
}

test("lines up environments and removes what nobody sees", async () => {
  const long = "word ".repeat(60).trim()
  expect(
    await format(`\\begin{document}
\\begin{itemize}
\\item One   two  \t
      \\item Three {
four }
\\end{itemize}



${long}
\\end{document}`)
  ).toBe(`\\begin{document}
\\begin{itemize}
  \\item One   two
  \\item Three {
    four }
\\end{itemize}

${long}
\\end{document}
`)
})

test("adds no space that LaTeX would print", async () => {
  const text = "A word\\begin{tabular}{c}a\\end{tabular}, and more.\n"
  expect(await format(text)).toBe(text)
  const spaces = "\u3000\u3000中文段落。\u00a0\n\u00a0b\u3000\n"
  expect(await format(spaces)).toBe(spaces)
})

test.each(["verbatim", "lstlisting", "minted", "alltt", "pycode", "python"])(
  "leaves the code in %s as it is",
  async (name) => {
    const code = `if x:\n\ty = [  \n\n\n  \\begin{a}\n  {\n`
    const text = `\\begin{center}\n\\begin{${name}}\n${code}\\end{${name}}\nb\n\\end{center}\n`
    const result = await format(text)
    expect(result).toContain(`{${name}}\n${code}\\end{${name}}`)
    expect(result).toContain("\n  b\n\\end{center}\n")
  }
)

test("knows the environments for code that the project defines", async () => {
  const files = {
    "setup.sty": `\\lstnewenvironment{shell}[1][]{}{}
\\newminted{rust}{} \\newminted[own]{go}{}
\\newtcblisting[auto counter]{box}{} \\DefineVerbatimEnvironment{out}{Verbatim}{}
\\newtcblisting[title={[x]}]{nested}{} \\RenewTCBListing{renewed}{}{}
\\CustomVerbatimEnvironment{custom}{Verbatim}{}
\\newenvironment{wrapped}[1][a]{\\small\\verbatim}{\\endverbatim}
\\NewDocumentEnvironment{document}{O{}}{\\VerbatimEnvironment}{}
\\newenvironment{normal}{\\begin{center}}{\\end{center}}`,
  }
  for (const name of [
    "shell",
    "rustcode",
    "rustcode*",
    "own",
    "box",
    "out",
    "nested",
    "renewed",
    "custom",
    "wrapped",
    "document",
  ]) {
    const text = `\\begin{${name}}\n\ta\n\n\n\n      b\n\\end{${name}}\n`
    expect(await format(text, "main.tex", files)).toBe(text)
  }
  expect(
    await format("\\begin{normal}\na\n\\end{normal}\n", "main.tex", files)
  ).toBe("\\begin{normal}\n  a\n\\end{normal}\n")
})

test.each([
  "\\begin{verbatim}\n\ta\n\tb\\end{verbatim}\n",
  "\\begin{verbatim}\tx\n\n\n  y\n\t\\end{verbatim}\n",
  "\\verb|x| \\verb*+%+ \\begin{lstlisting}\n\ta\n\n\n  b\n\\end{lstlisting}\n",
  "\\begin {verbatim}\n\ta\n\n\n  b\n\\end{verbatim}\n",
  "a \\begin{code}\tx\\end{code} b \\begin{code}\ty\\end{code}\n",
])("keeps every space of the code in %j", async (text) => {
  expect(await format(text)).toBe(text)
})

test("is quick with a line that a program wrote", async () => {
  const line = `${"\\begin{a}x\\end{a} ".repeat(20_000)}\\verb|a|`
  const started = performance.now()
  expect(await format(`{\n${line}\nb\n}\n`)).toBe(`{\n${line}\n  b\n}\n`)
  // Both runs of it. It took minutes.
  expect(performance.now() - started).toBeLessThan(5000)
})

test("is not misled by text about LaTeX", async () => {
  const text = `% \\begin{verbatim}
% \\end{verbatim}
\\verb|\\begin{verbatim}| starts it.
\\begin{center}
x
\\end{center}
\\begin{verbatim}
\ta
\\end{verbatim}
`
  const result = await format(text)
  expect(result).toContain("\n  x\n")
  expect(result).toContain("\n\ta\n")
})

test("leaves a text without words alone", async () => {
  expect(await format("")).toBe("")
  expect(await format(" \n\n")).toBe(" \n\n")
})

test("lines up a bibliography", async () => {
  expect(
    await format(
      "@book{a,\ntitle = {{T}eX},\n      year=1984,\n}\n",
      "refs.bib"
    )
  ).toBe("@book{a,\n  title = {{T}eX},\n  year=1984,\n}\n")
})
