import type { Diagnostic } from "@unitex/compiler-api"
import {
  parseBibtexLog,
  parseMakeindexLog,
} from "@unitex/compiler-node/latex-log"
import { says } from "./diagnostics.ts"
import { split, StorageFull, type Store } from "./store.ts"
import { TexliveError, type Texlive } from "./texlive.ts"
import { sha256 } from "./sha256.ts"
import * as text from "./text.ts"
import type { Program, Result } from "./program.ts"

const decoder = new TextDecoder()
const encoder = new TextEncoder()
// One pass, including every chapter and index in it.
const budget = 16 * 2 ** 20
const jobs = 16
const directivesPerFile = 100_000
type Cached = { key: string; result: Result }
const safe = (path: string) =>
  path.length <= 512 &&
  !path.startsWith("/") &&
  !path.includes("\0") &&
  !path.split("/").includes("..")
const directives = /^\\(citation|bibstyle|bibdata|@input)\{([^}\n]*)\}/gm

/** The program only reads these lines. Never follow an auxiliary file twice. */
function citations(root: string, aux: Map<string, string>) {
  const seen = new Set<string>()
  const lines: string[] = []
  function visit(path: string) {
    if (seen.has(path)) return
    seen.add(path)
    for (const [line, command, value] of (aux.get(path) ?? "").matchAll(
      directives
    )) {
      if (lines.length >= directivesPerFile) throw new RangeError()
      if (command === "@input") {
        if (aux.has(value!)) visit(value!)
        else if (value!.startsWith("./")) visit(value!.slice(2))
      } else lines.push(line)
    }
  }
  visit(root)
  return lines.join("\n") + "\n"
}

function splitIndexes(indexes: Map<string, Uint8Array>, name: string) {
  // splitidx normally writes tagged entries to one file. Its split
  // option and imakeidx already give us one file per index.
  const main = indexes.get(name + ".idx")
  if (main) {
    const source = decoder.decode(main)
    if (/^\\indexentry\[/m.test(source)) {
      const groups = new Map<string, string[]>()
      for (const [line, tag, entry] of source.matchAll(
        /^\\indexentry(?:\[([\w-]{1,64})\])?(\{.*)$/gm
      )) {
        const suffix = tag ?? "idx"
        const lines = groups.get(suffix) ?? []
        if (lines.length >= directivesPerFile) throw new RangeError()
        lines.push(tag ? "\\indexentry" + entry : line)
        groups.set(suffix, lines)
        if (groups.size > jobs) throw new RangeError()
      }
      indexes.delete(name + ".idx")
      for (const [suffix, lines] of groups)
        indexes.set(
          name + "-" + suffix + ".idx",
          encoder.encode(lines.join("\n") + "\n")
        )
    }
  }
}

/** Each pass has a fresh directory. Reuse results across passes and edits. */
export class References {
  readonly #cache = new Map<string, Cached>()
  readonly #texlive: Texlive
  readonly #run: (job: Program) => Promise<Result>
  constructor(texlive: Texlive, run: (job: Program) => Promise<Result>) {
    this.#texlive = texlive
    this.#run = run
  }

  async update(
    store: Store,
    folder: string,
    cwd: string,
    name: string,
    stopped: () => boolean
  ) {
    const diagnostics: Diagnostic[] = []
    let left = budget
    let projectFiles: string[] | undefined
    let count = 0
    let reads = 0
    const aux = new Map<string, string>()
    const indexes = new Map<string, Uint8Array>()
    const read = (path: string) => {
      if (++reads > 1024) throw new RangeError()
      const file = store.find(path)
      if (!file || file.kids) return null
      left -= file.size
      if (left < 0) throw new RangeError()
      return store.bytes(file)
    }
    const root =
      /^\/w\/build\/(?:bg\/)?(?:src-body-\d+|src|export-src)(?=\/|$)/.exec(
        cwd
      )?.[0] ?? cwd
    const input = (file: string) => {
      if (file.length > 512 || file.startsWith("/") || file.includes("\0"))
        return null
      for (const base of [cwd, root, folder]) {
        const path = "/" + split(base + "/" + file).join("/")
        if (!path.startsWith((base === folder ? folder : root) + "/")) continue
        const found = read(path)
        if (found) return found
      }
      const path = this.#texlive.search(file, "/texmf-dist/")
      return path ? read(path) : null
    }
    const next = new Map<string, Cached>()
    let program: Program["name"] = "BibTeX"
    const run = async (out: string, job: Program) => {
      if (++count > jobs) throw new RangeError()
      const key = JSON.stringify([
        job.args,
        ...Array.from(job.files, ([path, data]) => [path, sha256(data)]),
      ])
      const old = this.#cache.get(out)
      const result = old?.key === key ? old.result : await this.#run(job)
      if (stopped()) return
      if ("error" in result) {
        // A broken style should not consume another five seconds on each pass.
        if (
          result.error !== text.unreachable &&
          result.error !== text.programStopped(job.name)
        )
          next.set(out, { key, result })
        diagnostics.push(says("error", result.error))
        return
      }
      const { data, log } = result
      left -= log.length + (data?.length ?? 0)
      if (left < 0) throw new RangeError()
      next.set(out, { key, result })
      const files = (projectFiles ??= Array.from(store.files(root), ([path]) =>
        path.slice(root.length + 1)
      ))
      const reports =
        job.name === "BibTeX"
          ? parseBibtexLog(log, { files })
          : parseMakeindexLog(
              log
                .replaceAll("book.idx", () => out.slice(0, -3) + "idx")
                .replaceAll("book.ist", () => job.style ?? "book.ist"),
              { files }
            )
      for (const item of reports) {
        if (diagnostics.length >= 500) break
        diagnostics.push(
          job.name === "MakeIndex" && data
            ? { ...item, severity: "warning" }
            : item
        )
      }
      if (data) {
        store.removePath(folder + "/" + out)
        store.put(folder + "/" + out, data.slice())
      } else if (!reports.length)
        diagnostics.push(says("error", text.programStopped(job.name)))
    }
    try {
      for (const [path] of store.files(folder)) {
        const file = path.slice(folder.length + 1)
        if (!safe(file)) continue
        if (file.endsWith(".aux")) {
          if (aux.size >= 256) throw new RangeError()
          aux.set(file, decoder.decode(read(path)!))
        } else if (file.endsWith(".idx")) {
          program = "MakeIndex"
          if (indexes.size >= jobs) throw new RangeError()
          indexes.set(file, read(path)!)
        }
      }
      for (const [file, source] of aux) {
        if (stopped()) return []
        if (
          !/^\\bibdata\{/m.test(source) ||
          store.find(folder + "/" + file.slice(0, -3) + "bcf")
        )
          continue
        program = "BibTeX"
        const body = citations(file, aux)
        const files = new Map<string, Uint8Array>([
          ["book.aux", encoder.encode(body)],
        ])
        let missing = false
        for (const [, cmd, value] of body.matchAll(directives)) {
          if (cmd === "bibstyle") {
            const style = input(value + ".bst")
            if (style) files.set(value + ".bst", style)
            else {
              diagnostics.push(
                says("error", text.missingBibStyle(value!.slice(0, 512)))
              )
              missing = true
            }
          } else if (cmd === "bibdata") {
            for (const db of value!.split(",", 1025)) {
              const bytes = input(db + ".bib")
              if (bytes) files.set(db + ".bib", bytes)
            }
          }
        }
        if (!missing)
          await run(file.slice(0, -3) + "bbl", {
            name: program,
            files,
            args: [],
          })
      }
      program = "MakeIndex"
      const recorded = read(folder + "/" + name + ".rtex-idxcmd")
      if (recorded && recorded.length > 65536) throw new RangeError()
      const commands = decoder.decode(recorded ?? undefined).split("\n")
      splitIndexes(indexes, name)
      indexesLoop: for (const [file, bytes] of indexes) {
        let styleName: string | undefined
        if (stopped()) return []
        const words =
          commands
            .find((line) => line.trimEnd().endsWith(" " + file))
            ?.trim()
            .split(/\s+/) ?? []
        const args: string[] = []
        const files = new Map([["book.idx", bytes]])
        let skip = false
        if (words.length && words[0] !== "makeindex") skip = true
        for (let i = 1; i < words.length - 1; i++) {
          const flag = words[i]!
          if (/^-[cglqrLT]+$/.test(flag)) args.push(flag)
          else if (flag === "-s" && i + 1 < words.length - 1) {
            const style = words[++i]!.replace(/\.ist$/, "")
            const data = input(style + ".ist")
            if (!data) {
              diagnostics.push(
                says("error", text.missingIndexStyle(style.slice(0, 512)))
              )
              continue indexesLoop
            }
            styleName = style + ".ist"
            files.set("book.ist", data)
            args.push("-s", "book.ist")
          } else skip = true
        }
        if (skip) {
          diagnostics.push(says("warning", text.needsProgram("index")))
          continue
        }
        await run(file.slice(0, -3) + "ind", {
          name: program,
          files,
          args,
          ...(styleName ? { style: styleName } : {}),
        })
      }
      this.#cache.clear()
      for (const [path, value] of next) this.#cache.set(path, value)
    } catch (error) {
      if (!(
        error instanceof RangeError ||
        error instanceof TexliveError ||
        error instanceof StorageFull
      ))
        throw error
      diagnostics.push(
        says(
          "error",
          error instanceof TexliveError
            ? text.unreachable
            : text.programMemory(program)
        )
      )
    }
    return diagnostics.slice(0, 500)
  }
}
