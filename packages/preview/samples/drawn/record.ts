/**
 * Records what rtex makes of a few documents: the pages it sends, one edit of a
 * paragraph, and the PDF of the same run. The tests draw and compare them, so
 * they need no TeX. It needs rtex, a TeX Live, and fontTools for Python:
 *
 *   RTEX=…/rtex RTEX_TEXDIR=…/tex \
 *     node packages/preview/samples/drawn/record.ts [name …]
 *
 * The folder `tex` is from our fork, https://github.com/ZTL-UwU/realtime-tex.
 * record-engine.ts records the documents of `tex/engine` with our own engine.
 *
 * `--out folder` writes somewhere else. The recordings contain fonts, so record
 * only documents whose fonts may be passed on, and name them in LICENSES.txt.
 */
import { execFileSync, spawn } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"

import {
  type DrawnPage,
  encodeMessage,
  type SourceLocation,
  type WirePreview,
} from "@unitex/compiler-api"
import {
  type DisplayList,
  type Item,
  type Line,
  type ListFont,
  readDisplayList,
  spPerPoint,
} from "@unitex/compiler-api/display-list/driver"
import { writeDisplayList } from "@unitex/compiler-api/display-list/write"

import type { Recording } from "./load.ts"
import { Maker } from "./maker.ts"

interface Sample {
  folder: string
  main: string
  /** Replaces a text in the main file, to record how a paragraph changes. */
  edit?: [string, string]
}

const projectPath = (path: string) => path as SourceLocation["path"]

const here = import.meta.dirname
const root = join(here, "../../../..")
const project = (name: string) => join(root, "samples", name)
const own = (main: string, more: Partial<Sample> = {}): Sample => ({
  folder: join(here, "tex"),
  main,
  ...more,
})
const samples: Record<string, Sample> = {
  article: {
    folder: project("latex-article"),
    main: "main.tex",
    edit: ["Key properties", "The most important key properties"],
  },
  images: { folder: project("latex-images"), main: "main.tex" },
  "multi-file": { folder: project("latex-multi-file"), main: "main.tex" },
  index: { folder: project("latex-index"), main: "main.tex" },
  lualatex: { folder: project("latex-engine-lualatex"), main: "main.tex" },
  letters: own("letters.tex"),
  text: own("text.tex"),
  math: own("math.tex"),
  look: own("look.tex"),
  clip: own("clip.tex"),
  mixed: own("mixed.tex", {
    edit: ["above it can change", "above has changed"],
  }),
}

const { values, positionals } = parseArgs({
  options: { out: { type: "string" } },
  allowPositionals: true,
})
const out = values.out ? resolve(values.out) : here
const names = positionals.length > 0 ? positionals : Object.keys(samples)
const rtex = process.env.RTEX
if (!rtex) throw new Error("Set RTEX to the rtex program")

const find = (name: string) => {
  try {
    const found = execFileSync("kpsewhich", [name], { encoding: "utf8" })
    return found.trim() || null
  } catch {
    return null
  }
}

/** What `rtex serve` says. The parts that we use. */
interface Row {
  page: number
  first_line: number
  xs: number[]
  baselines: number[]
}
interface Unit {
  uid: number
  span: number
  file: string
  first_line: number
  last_line: number
}
type Message = {
  event?: string
  reply?: string
  convergence?: { state: string }
  placements?: { par_id: number; fragments: Row[] }[]
  par_id?: number
  fragments?: Row[]
  dl?: JsonList
  units?: Unit[]
  images?: Record<string, { file: string; page: number }>
}
interface JsonList {
  width: number
  height: number
  fonts: Record<string, Partial<ListFont>>
  images_info?: Record<string, { file: string; page: number }>
  other: unknown[][]
  lines: {
    x: number
    y: number
    w: number
    h: number
    d: number
    items: unknown[][]
  }[]
}

async function record(name: string, sample: Sample): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "record-"))
  const folder = join(work, "project")
  cpSync(sample.folder, folder, { recursive: true })
  if (sample.folder === join(here, "tex")) {
    const assets = join(folder, "assets")
    cpSync(join(project("latex-images"), "assets"), assets, { recursive: true })
    cpSync(join(here, "../../fonts"), assets, { recursive: true })
  }
  const text = readFileSync(join(folder, sample.main), "utf8")

  const build = join(work, "build")
  const engine = spawn(
    rtex!,
    [
      "serve",
      "--project",
      folder,
      "--main",
      sample.main,
      "--build",
      build,
    ].concat(["--no-restore-layout", "--no-picture-cache"]),
    { stdio: ["pipe", "pipe", "inherit"] }
  )
  const messages = createInterface({ input: engine.stdout })[
    Symbol.asyncIterator
  ]()
  const until = async (matches: (message: Message) => boolean) => {
    for (;;) {
      const { done, value } = await messages.next()
      if (done) throw new Error("rtex stopped")
      const message = JSON.parse(value) as Message
      if (matches(message)) return message
    }
  }
  const send = (command: object) =>
    engine.stdin.write(`${JSON.stringify(command)}\n`)

  try {
    const layout = await until(
      ({ event, convergence }) =>
        event === "LayoutUpdate" && convergence?.state !== "Converging"
    )
    send({ cmd: "units" })
    const { units } = await until(({ reply }) => reply === "units")
    const pass = join(build, "bg", newest(join(build, "bg")))
    const stem = basename(sample.main, ".tex")
    const pdf = readFileSync(join(pass, `${stem}.pdf`))
    const count = readdirSync(pass).filter((file) =>
      /\.rtex-page\d+\.bin$/.test(file)
    ).length
    const lists = Array.from({ length: count }, (_, i) =>
      readFileSync(join(pass, `${stem}.rtex-page${i + 1}.bin`))
    )
    const maker = new RtexMaker((name) => {
      const own = resolve(folder, name)
      const file = existsSync(own) ? own : find(name)
      return file ? new Uint8Array(readFileSync(file)) : null
    })
    const pages = await Promise.all(
      lists.map((bytes, page) => maker.page(bytes, page))
    )
    const files = textFiles(folder)
    // Others are of files that TeX wrote, whose paths belong to this computer.
    const own = units!
      .map((unit) => ({
        ...unit,
        path: projectPath(unit.file.replace("./", "")),
      }))
      .filter(({ path }) => path in files)
    const used = new Set<string>(own.map(({ path }) => path))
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
      units: own.map(({ uid, path, first_line, last_line }) => ({
        id: uid,
        path,
        first: first_line,
        last: last_line,
      })),
      // The folder also has the other documents.
      files: Object.fromEntries(
        Object.entries(files).filter(([path]) => used.has(path))
      ),
    }

    if (sample.edit) {
      const [before, after] = sample.edit
      const start = Buffer.byteLength(text.slice(0, text.indexOf(before)))
      const end = start + Buffer.byteLength(before)
      send({ cmd: "edit", path: sample.main, start, end, text: after })
      const update = await until(({ event }) => event === "ParagraphUpdate")
      recording.edit = await maker.edit(pages, lists, update, layout)
      recording.files[projectPath(sample.main)] = text.replace(before, after)
      const unit = units!.find(({ span }) => span === update.par_id)
      recording.edited = unit!.uid
      send({ cmd: "request_layout" })
      await until(
        ({ event, convergence }) =>
          event === "LayoutUpdate" && convergence?.state !== "Converging"
      )
      const next = join(build, "bg", newest(join(build, "bg")))
      if (next === pass) throw new Error("The edit has no PDF")
      recording.editedPdf = new Uint8Array(
        readFileSync(join(next, `${stem}.pdf`))
      )
    }
    if (count !== pages.length) throw new Error("Pages are missing")
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, `${name}.bin`), encodeMessage(recording))
    writeFileSync(join(out, `${name}.pdf`), pdf)
    const fonts = await maker.subsetFonts([
      ...pages,
      ...((recording.edit as { pages: DrawnPage[] } | undefined)?.pages ?? []),
    ])
    writeFileSync(join(out, `${name}.fonts`), encodeMessage(fonts))
    const fromPdf = pages.filter(({ pdf }) => pdf).map(({ page }) => page + 1)
    console.log(
      name,
      `${count} pages`,
      `from the PDF: ${fromPdf.join() || "none"}`
    )
  } finally {
    engine.kill()
    rmSync(work, { recursive: true, force: true })
  }
}

/** The folder of the last pass that wrote its pages. */
function newest(folder: string): string {
  const passes = readdirSync(folder)
    .filter((name) => /^pass-\d+$/.test(name))
    .filter((name) =>
      readdirSync(join(folder, name)).some((file) => file.endsWith(".bin"))
    )
  return passes.sort((a, b) => Number(a.slice(5)) - Number(b.slice(5))).at(-1)!
}

function textFiles(folder: string): Recording["files"] {
  const files: Recording["files"] = {}
  for (const name of readdirSync(folder, {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!/\.tex$/.test(name)) continue
    files[projectPath(name)] = readFileSync(join(folder, name), "utf8")
  }
  return files
}

class RtexMaker extends Maker {
  /** The pages on which rows of the edited unit are, or were. */
  async edit(
    pages: DrawnPage[],
    lists: Uint8Array[],
    update: Message,
    layout: Message
  ): Promise<WirePreview> {
    const live = fromJson(update.dl!)
    if (!(await this.canDraw(live))) throw new Error("The edit is not drawable")
    const list = writeDisplayList(live)
    const old = layout.placements!.find(
      ({ par_id }) => par_id === update.par_id
    )
    const changed = new Set(
      [...(old?.fragments ?? []), ...update.fragments!].map(
        ({ page }) => page - 1
      )
    )
    const edited = [...changed].map((number): DrawnPage => {
      const page = pages[number]!
      const { lines } = readDisplayList(lists[number]!)
      const rows = (old?.fragments ?? []).filter(
        ({ page }) => page === number + 1
      )
      const near = (a: number, b: number) => Math.abs(a - b) <= 64
      const hidden = lines.flatMap((line, i) =>
        rows.some(({ xs, baselines }) =>
          baselines.some(
            (y, j) => near(y, line.baseline) && near(xs[j]!, line.x)
          )
        )
          ? [i]
          : []
      )
      const placed = update
        .fragments!.filter(({ page }) => page === number + 1)
        .flatMap(({ first_line, xs, baselines }) =>
          baselines.map((y, i) => ({ line: first_line - 1 + i, x: xs[i]!, y }))
        )
      const pad = 1
      return {
        ...page,
        version: ++this.version,
        pdf: page.pdf && {
          ...page.pdf,
          covered: hidden.map((i) => {
            const { x, baseline, width, height, depth } = lines[i]!
            return {
              x: x / spPerPoint - pad,
              y: (baseline - height) / spPerPoint - pad,
              width: width / spPerPoint + 2 * pad,
              height: (height + depth) / spPerPoint + 2 * pad,
            }
          }),
        },
        parts: [
          ...page.parts.map((part) => ({ ...part, hidden })),
          {
            list,
            rows: placed,
            hidden: [],
            images: this.partImages(live.images),
          },
        ],
      }
    })
    return {
      kind: "drawn-pages",
      full: false,
      complete: true,
      incomplete: false,
      pageCount: pages.length,
      fonts: [],
      images: [],
      pages: edited,
    }
  }
}

/** A list as `rtex serve` prints it. A driver gets the packed form instead. */
function fromJson(json: JsonList): DisplayList {
  const number = (value: unknown) => (typeof value === "number" ? value : 0)
  const items = (values: unknown[][]) =>
    values.flatMap((value): Item[] => {
      const [type, ...rest] = value
      const [a, b, c, d, e, f, g] = rest.map(number) as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ]
      if (type === "g") {
        const index = typeof rest[2] === "number" ? rest[2] : -1
        const glyphs = Int32Array.of(b, index, d, f)
        return [{ type: "glyphs", font: a, baseline: e, expansion: g, glyphs }]
      }
      if (type === "r")
        return [{ type: "rule", x: a, y: b, width: c, height: d }]
      if (type === "c") {
        const command = (["set", "push", "pop", "keep"] as const)[b]!
        return [
          { type: "color", stack: a, command, data: String(rest[2] ?? "") },
        ]
      }
      if (type === "m") return []
      return [{ type: "unknown", what: String(type) }]
    })
  return {
    width: json.width,
    height: json.height,
    isPage: false,
    fonts: new Map(
      Object.entries(json.fonts).map(([id, font]) => [
        Number(id),
        {
          size: Math.round(font.size!),
          subfont: font.subfont ?? 0,
          slant: font.slant ?? 0,
          extend: font.extend ?? 0,
          squeeze: font.squeeze ?? 0,
          filename: font.filename ?? "",
          name: font.name ?? "",
        },
      ])
    ),
    images: new Map(),
    flags: [],
    other: items(json.other),
    lines: json.lines.map((line): Line => ({
      x: line.x,
      baseline: line.y,
      width: line.w,
      height: line.h,
      depth: line.d,
      unit: null,
      row: 0,
      items: items(line.items),
    })),
  }
}

for (const name of names) await record(name, samples[name]!)
