import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

import type { ProvidedTarget } from "@unitex/compiler-api"
import { chooseEngine, type Engine } from "@unitex/compiler-api/choose-engine"
import { toolchainManifestSchema } from "@unitex/compiler-api/toolchain"
import { latexmkPreset, presets, typstPreset } from "@unitex/compiler-node"
import { projectPath } from "@unitex/project-model"

import { fillArguments } from "../src/arguments.ts"
import {
  buildOnce,
  createDriver,
  isInstalled,
  latex,
  standIn,
  temporaryFolder,
} from "./harness.ts"

describe("presets", () => {
  test("both validate against the manifest schema", () => {
    expect(presets.map(({ id }) => id)).toEqual(["latexmk", "typst"])
    for (const preset of presets) {
      expect(() => toolchainManifestSchema.parse(preset)).not.toThrow()
    }
  })

  test("latexmk places -norc before -r {latexmkrc}", () => {
    const norc = latexmkPreset.build.indexOf("-norc")
    const r = latexmkPreset.build.indexOf("-r")
    const rc = latexmkPreset.build.indexOf("{latexmkrc}")
    expect(norc).toBeGreaterThan(0)
    expect(r).toBeGreaterThan(norc)
    expect(rc).toBe(r + 1)
  })

  test("finished command lines for each preset", () => {
    const texts = {
      main: "chapters/main.tex",
      jobname: "main",
      out: "/tmp/out",
      latexmkrc: "/tmp/tools/latexmkrc",
    }

    for (const [engine, flag] of [
      ["pdflatex", "-pdf"],
      ["xelatex", "-pdfxe"],
      ["lualatex", "-pdflua"],
    ] as const) {
      expect(
        fillArguments(latexmkPreset.build.slice(1), {
          texts,
          lists: {
            engineArgs: latexmkPreset.engineArgs![engine]!,
            shellEscape: latexmkPreset.shellEscape!.off,
          },
        })
      ).toEqual([
        "-norc",
        "-r",
        "/tmp/tools/latexmkrc",
        flag,
        "-no-shell-escape",
        "-synctex=1",
        "-file-line-error",
        "-interaction=nonstopmode",
        "-outdir=/tmp/out",
        "chapters/main.tex",
      ])
    }

    expect(
      fillArguments(typstPreset.build.slice(1), {
        texts: { ...texts, main: "chapters/main.typ" },
        lists: {},
      })
    ).toEqual([
      "compile",
      "--diagnostic-format",
      "short",
      "--root",
      ".",
      "--font-path",
      ".",
      "chapters/main.typ",
      "/tmp/out/main.pdf",
    ])
  })
})

describe("version detection from recorded --version output", () => {
  const probeWith = (preset: (typeof presets)[number], output: string) => {
    const manifest = standIn("compiler.mjs", {
      id: preset.id,
      name: preset.name,
      language: preset.language,
      probe: [process.execPath, "-e", `console.log(${JSON.stringify(output)})`],
      version: preset.version,
      ...(preset.engineArgs && { engineArgs: preset.engineArgs }),
      ...(preset.language === "typst" && {
        engineArgs: undefined,
        shellEscape: undefined,
        synctex: undefined,
        build: [
          process.execPath,
          "-e",
          "process.exit(0)",
          "{main}",
          "{out}/{jobname}.pdf",
        ],
        diagnostics: "typst-short",
      }),
    })
    return createDriver(manifest).probe()
  }

  test("TeX Live 2026", async () => {
    const output = [
      "pdfTeX 3.141592653-2.6-1.40.29 (TeX Live 2026/Arch Linux)",
      "kpathsea version 6.4.2",
    ].join("\n")
    const info = await probeWith(latexmkPreset, output)
    expect(info.version).toBe("2026")
    expect(info.provides).toEqual([
      { language: "latex", engine: "pdflatex", texlive: "2026" },
      { language: "latex", engine: "xelatex", texlive: "2026" },
      { language: "latex", engine: "lualatex", texlive: "2026" },
    ])
  })

  test.each([
    ["MiKTeX-pdfTeX 4.21 (MiKTeX 25.12)\nCopyright ...", "MiKTeX 25.12"],
    [
      "pdfTeX 3.141592653-2.6-1.40.29 (MiKTeX 25.4)\nCopyright ...",
      "MiKTeX 25.4",
    ],
  ])("MiKTeX: %s", async (output, expected) => {
    const info = await probeWith(latexmkPreset, output)
    expect(info.version).toBe(expected)
    expect(info.provides).toEqual([
      { language: "latex", engine: "pdflatex", texlive: null },
      { language: "latex", engine: "xelatex", texlive: null },
      { language: "latex", engine: "lualatex", texlive: null },
    ])
  })

  test("Typst CLI", async () => {
    const info = await probeWith(typstPreset, "typst 0.15.1 (9dfd3a08)\n")
    expect(info.version).toBe("0.15.1")
    expect(info.provides).toEqual([{ language: "typst", version: "0.15.1" }])
  })
})

test.each(["TeX Live 2027/dev", "TeX Live 2027/dev/Debian", "TeX Live"])(
  "%s has no year",
  (banner) => {
    const pattern = new RegExp(latexmkPreset.version!)
    expect(pattern.exec(`pdfTeX 3.14 (${banner})`)).toBeNull()
    expect(pattern.exec("pdfTeX 3.14 (TeX Live 2025/Debian)")?.[1]).toBe("2025")
  }
)

const has = (file: string) =>
  isInstalled("latexmk") &&
  spawnSync("kpsewhich", [file], { encoding: "utf8" }).stdout.trim() !== ""

test.skipIf(!has("glossaries.sty")).each(["", "glossary/"])(
  "sorts the lists of the package glossaries in %s",
  async (folder) => {
    const { last, pdf, log, folder: files } = await buildGlossary(folder)
    expect(last, log).toMatchObject({ type: "done", ok: true })
    expect(pdf).not.toBeNull()
    expect(files).toEqual([
      expect.stringMatching(/glossentry{a}[^]*glossentry{z}/),
      expect.stringContaining("glossentry{pdf}"),
    ])
  },
  60_000
)

/** Returns the sorted lists too, of terms and of acronyms. */
async function buildGlossary(inside: string) {
  const outputFolder = join(temporaryFolder(), "output")
  const project = latex(
    {
      [`${inside}main.tex`]: String.raw`\documentclass{article}
\usepackage[acronym]{glossaries}
\makeglossaries
\newglossaryentry{z}{name={Zebra},description={An animal}}
\newglossaryentry{a}{name={Aardvark},description={Another}}
\newacronym{pdf}{PDF}{Portable Document Format}
\begin{document}
\gls{z} \gls{a} \gls{pdf}
\printglossaries
\end{document}`,
    },
    { main: `${inside}main.tex` }
  )
  const built = await buildOnce(project, latexmkPreset, { outputFolder })
  const names = readdirSync(outputFolder, { recursive: true }) as string[]
  const folder = [".gls", ".acr"].map((extension) => {
    const name = names.find((it) => it.endsWith(extension))
    return name ? readFileSync(join(outputFolder, name), "utf8") : ""
  })
  return { ...built, folder }
}

describe("MiKTeX's installer", () => {
  const fakeLatexmk = `#!/usr/bin/env perl
sub Run_subst {
  my $command = $_[0];
  $command =~ s/%S/$quote$_[3]$quote/;
  system($command);
}
sub kpsewhich { }
sub add_cus_dep { }
my $out = '';
for my $i ( 0 .. $#ARGV ) {
  if ( $ARGV[$i] eq "-r" ) {
    open( my $file, "<", $ARGV[ $i + 1 ] ) or die;
    local $/;
    my $code = <$file>;
    eval $code;
    die $@ if $@;
  }
  $out = $1 if $ARGV[$i] =~ /^-outdir=(.*)$/;
}
exit 0 if grep { $_ eq "-version" } @ARGV;
$quote = '"';
Run_subst( "$_ %S", 0, '', $ARGV[-1] )
  for qw(pdflatex xelatex lualatex bibtex makeindex xdvipdfmx biber);
`

  test.skipIf(!isInstalled("perl") || process.platform === "win32").each([
    ["MiKTeX 25.12", true],
    ["TeX Live 2026/Arch Linux", false],
  ])("with %s, is off: %s", async (banner, expected) => {
    const tools = temporaryFolder()
    writeFileSync(join(tools, "latexmk"), fakeLatexmk, { mode: 0o755 })
    const names = "pdflatex xelatex lualatex bibtex makeindex xdvipdfmx biber"
    for (const name of names.split(" ")) {
      writeFileSync(
        join(tools, name),
        `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "pdfTeX, version 99.9 (${banner})"
  exit 0
fi
echo "ARGS:${name} $*"
`,
        { mode: 0o755 }
      )
    }
    const { log } = await buildOnce(latex({ "main.tex": "x" }), latexmkPreset, {
      programFolders: [tools],
    })
    const without = [...log.matchAll(/^ARGS:(\w+)(.*)$/gm)].filter(
      ([, , rest]) => !rest!.includes("--miktex-disable-installer")
    )
    expect(without.map(([, name]) => name)).toEqual(
      expected ? ["biber"] : names.split(" ")
    )
  })
})

describe("engine selection", () => {
  const makeEngine = (
    id: string,
    language: "latex" | "typst",
    place: Engine["place"],
    provides: ProvidedTarget[]
  ): Engine => ({
    driver: {
      id,
      language,
      probe: async () => {
        throw new Error("unused")
      },
      open: async () => {
        throw new Error("unused")
      },
    },
    place,
    probe: {
      ok: true,
      info: {
        name: id,
        version: null,
        provides,
        incremental: place === "browser",
        missing: [],
      },
    },
  })

  test("built-in browser Typst stays the default for live preview over Typst CLI", () => {
    const choice = chooseEngine({
      requirement: {
        language: "typst",
        version: "0.15.1",
        main: projectPath("main.typ"),
      },
      slot: "live",
      engines: [
        makeEngine("typst-wasm", "typst", "browser", [
          { language: "typst", version: "0.15.1" },
        ]),
        makeEngine("typst", "typst", "local", [
          { language: "typst", version: "0.15.1" },
        ]),
      ],
    })
    expect(choice.chosen?.driver.id).toBe("typst-wasm")
    expect(choice.chosen?.place).toBe("browser")
  })
})
