/**
 * Records what our own TeX engine makes of the documents in `tex/engine`, as
 * record.ts does with rtex. It needs a build of the engine and its TeX Live
 * files, see tooling/tex-engine, and fontTools for Python:
 *
 *   node packages/preview/samples/drawn/record-engine.ts OUT TEXLIVE_BUNDLE
 *
 * The recordings contain fonts: name them in LICENSES.txt.
 */
import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import { encodeMessage } from "@unitex/compiler-api"

import type { Recording } from "./load.ts"
import { Maker } from "./maker.ts"

const [engine, bundle] = process.argv.slice(2)
if (!engine || !bundle) throw new Error("Give the engine and its TeX Live")
const here = import.meta.dirname
const root = join(here, "../../../..")
const documents = join(here, "tex/engine")

for (const main of readdirSync(documents)) {
  const name = basename(main, ".tex")
  const work = mkdtempSync(join(tmpdir(), "record-"))
  try {
    const project = join(work, "project")
    cpSync(join(documents, main), join(project, main))
    const assets = join(root, "samples/latex-images/assets")
    cpSync(assets, join(project, "assets"), { recursive: true })
    const to = join(work, "saved")
    const save = join(root, "tooling/tex-engine/test/save.mjs")
    execFileSync("node", [save, engine, bundle, join(project, main), to], {
      stdio: "inherit",
    })

    const fonts = new Map(
      readdirSync(to, { recursive: true, encoding: "utf8" }).map((path) => [
        basename(path),
        join(to, path),
      ])
    )
    const maker = new Maker((name) => {
      const file = name.startsWith("/")
        ? join(to, name)
        : name.includes("/")
          ? join(project, name)
          : fonts.get(name)
      return file && existsSync(file)
        ? new Uint8Array(readFileSync(file))
        : null
    })
    const count = readdirSync(join(to, "pages")).length
    const pages = await Promise.all(
      Array.from({ length: count }, (_, page) =>
        maker.page(
          new Uint8Array(readFileSync(join(to, `pages/${page + 1}.bin`))),
          page
        )
      )
    )
    const recording: Recording = {
      start: {
        kind: "drawn-pages",
        full: true,
        complete: true,
        incomplete: false,
        pageCount: count,
        fonts: [],
        images: [...maker.images.values()],
        pages,
      },
      units: [],
      files: {},
    }
    writeFileSync(join(here, `${name}.bin`), encodeMessage(recording))
    cpSync(join(to, "document.pdf"), join(here, `${name}.pdf`))
    const used = await maker.subsetFonts(pages)
    writeFileSync(join(here, `${name}.fonts`), encodeMessage(used))
    const fromPdf = pages.filter(({ pdf }) => pdf).map(({ page }) => page + 1)
    console.log(name, `from the PDF: ${fromPdf.join() || "none"}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
