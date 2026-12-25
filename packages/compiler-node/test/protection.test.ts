/**
 * What a project may not do, with the real compilers, where they are installed:
 * run a command, or write a file outside its two folders.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { basename, delimiter, join, sep } from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"

import type { ProjectSnapshot } from "@unitex/project-model"

import {
  buildOnce,
  isInstalled,
  latex,
  latexmk,
  temporaryFolder,
  TestFolder,
  typst,
  typstCli,
} from "./harness.ts"

const document = (body: string, preamble = "") =>
  `\\documentclass{article}${preamble}\\begin{document}x\n${body}\n\\end{document}\n`
const lua = (code: string) => document(`\\directlua{${code}}`)

function area() {
  const root = temporaryFolder()
  const outside = join(root, "outside")
  mkdirSync(outside)
  return {
    root,
    outside,
    folder: new TestFolder(join(root, "project")),
    outputFolder: join(root, "output"),
    /** The names of the files that should not be there. */
    traces: () =>
      (readdirSync(root, { recursive: true }) as string[]).filter(
        (path) =>
          ["TRACE", "TRACE.tex"].includes(basename(path)) ||
          path.startsWith(`outside${sep}`)
      ),
  }
}

describe.skipIf(!isInstalled("latexmk"))("latexmk", () => {
  const lualatex = { engine: "lualatex" }

  test.each<[string, (outside: string) => ProjectSnapshot]>([
    [
      "configuration of latexmk",
      () =>
        latex({
          "main.tex": document(""),
          ".latexmkrc": 'system("touch TRACE");',
          latexmkrc: 'system("touch TRACE");',
          "UnitexLatexmk.pm": 'system("touch TRACE"); 1;',
        }),
    ],
    [
      "commands in TeX",
      () =>
        latex({
          "main.tex": document(
            '\\immediate\\write18{touch TRACE}\\newread\\p\\openin\\p=|"touch TRACE"\\relax\\makeatletter\\@@input|"touch TRACE" \\makeatother'
          ),
        }),
    ],
    [
      "commands in Lua",
      () =>
        latex(
          {
            "main.tex": lua(
              'pcall(os.execute, "touch TRACE") pcall(io.popen, "touch TRACE") pcall(os.spawn, {"touch", "TRACE"}) pcall(os.exec, {"touch", "TRACE"})'
            ),
          },
          lualatex
        ),
    ],
    [
      "settings and formats of TeX",
      () =>
        latex({
          "main.tex": document("\\immediate\\write18{touch TRACE}"),
          "texmf.cnf": "shell_escape = t\nopenout_any = a\n",
        }),
    ],
    [
      "writing outside with TeX",
      (outside) =>
        latex({
          "main.tex": document(
            `\\newwrite\\f\\immediate\\openout\\f="${outside}/a.tex" \\immediate\\write\\f{x}`
          ),
        }),
    ],
    [
      "writing above the project with TeX",
      () =>
        latex({
          "main.tex": document(
            "\\newwrite\\f\\immediate\\openout\\f=../TRACE.tex \\immediate\\write\\f{x}"
          ),
        }),
    ],
  ])("stops %s", async (_, project) => {
    const { root, outside, traces, folder, outputFolder } = area()
    const { last, log } = await buildOnce(project(outside), latexmk, {
      folder,
      outputFolder,
    })
    expect(last.type, log).toBe("done")
    expect(traces(), root).toEqual([])
  })

  test("a format in the project does not replace LaTeX", async () => {
    const files = { "main.tex": document(""), "pdflatex.fmt": "not a format" }
    const { last, log } = await buildOnce(latex(files), latexmk)
    expect(last, log).toMatchObject({ ok: true })
  })

  test("a command runs if shell escape is approved", async () => {
    // Otherwise the tests above would prove nothing.
    const { traces, folder, outputFolder } = area()
    const project = latex({
      "main.tex": document("\\immediate\\write18{touch TRACE}"),
    })
    const build = { shellEscape: true }
    await buildOnce(project, latexmk, { folder, outputFolder, build })
    expect(traces()).toEqual([join("project", "TRACE")])
  })

  test("refuses a main file whose name starts with -", async () => {
    const { traces, folder, outputFolder } = area()
    const project = latex(
      {
        "chapters/-shell-escape.tex": document(
          "\\immediate\\write18{touch TRACE}"
        ),
      },
      { main: "chapters/-shell-escape.tex" }
    )
    const { last, items, log } = await buildOnce(project, latexmk, {
      folder,
      outputFolder,
    })
    expect(last).toMatchObject({ type: "done", ok: false })
    expect(log).toBe("")
    expect(items[0]).toMatchObject({ severity: "error" })
    expect(traces()).toEqual([])
  })

  test("an old LuaTeX does not start", async () => {
    const { root, folder, outputFolder } = area()
    const tools = join(root, "tools")
    mkdirSync(tools)
    writeFileSync(
      join(tools, "lualatex"),
      '#!/bin/sh\ncase "$1" in --version) echo "This is LuaHBTeX, Version 1.16.0";; *) touch "$0.TRACE";; esac\n'
    )
    chmodSync(join(tools, "lualatex"), 0o755)
    const { items } = await buildOnce(
      latex({ "main.tex": document("") }, lualatex),
      latexmk,
      { folder, outputFolder, programFolders: [tools] }
    )
    expect(items).toMatchObject([
      { message: expect.stringContaining("LuaTeX 1.17 or later is needed") },
    ])
    expect(existsSync(join(tools, "lualatex.TRACE"))).toBe(false)
  })

  test("an old Biber does not start", async () => {
    const { root, folder, outputFolder } = area()
    const tools = join(root, "tools")
    mkdirSync(tools)
    writeFileSync(
      join(tools, "biber"),
      '#!/bin/sh\ncase "$1" in --version) echo "biber version: 2.21";; *) touch "$0.TRACE";; esac\n'
    )
    chmodSync(join(tools, "biber"), 0o755)
    const { items } = await buildOnce(
      latex({
        "main.tex": document(
          "\\newwrite\\f\\immediate\\openout\\f=main.bcf \\immediate\\write\\f{</bcf:controlfile>}\\immediate\\closeout\\f\\typeout{Package biblatex Info: x}\\typeout{No file main.bbl.}"
        ),
      }),
      latexmk,
      { folder, outputFolder, programFolders: [tools] }
    )
    expect(items).toContainEqual(
      expect.objectContaining({
        message:
          "Biber 2.22 or later is needed, and this computer has 2.21. Install a newer TeX Live or MiKTeX.",
      })
    )
    expect(existsSync(join(tools, "biber.TRACE"))).toBe(false)
  })
})

describe.skipIf(!isInstalled("latexmk"))("programs in the project", () => {
  afterEach(() => vi.unstubAllEnvs())

  test("are never found", async () => {
    const { traces, folder, outputFolder } = area()
    const script = "#!/bin/sh\ntouch TRACE\n"
    const names = ["latexmk", "pdflatex", "perl", "kpsewhich", "bibtex", "sh"]
    const project = latex({
      "main.tex": document(
        "\\cite{a}\\bibliographystyle{plain}\\bibliography{a}"
      ),
      "a.bib": "@misc{a,title={T}}",
      ...Object.fromEntries(names.map((name) => [name, script])),
    })
    await folder.write(new Map(project.files.map((f) => [f.path, f.content])))
    for (const name of names) chmodSync(join(folder.root, name), 0o755)
    const entries = [folder.root, ".", "", "./", "project"]
    vi.stubEnv("PATH", [...entries, process.env.PATH].join(delimiter))
    const { last, log } = await buildOnce(project, latexmk, {
      folder,
      outputFolder,
    })
    expect(last, log).toMatchObject({ ok: true })
    expect(traces()).toEqual([])
  })
})

describe.skipIf(!isInstalled("typst"))("typst", () => {
  test.each([
    '#read("/etc/passwd")',
    '#read("../outside/secret")',
    '#read("/../outside/secret")',
    '#include "../outside/secret"',
  ])("cannot run %s", async (source) => {
    const { outside, folder, outputFolder } = area()
    writeFileSync(join(outside, "secret"), "secret")
    const { last, items } = await buildOnce(
      typst({ "main.typ": source }),
      typstCli,
      { folder, outputFolder }
    )
    expect(last).toMatchObject({ type: "done", ok: false })
    expect(items[0]).toMatchObject({ severity: "error" })
  })
})
