import type { Diagnostic } from "@unitex/compiler-api"
import {
  parseBibtexLog,
  parseMakeindexLog,
} from "@unitex/compiler-node/latex-log"
import type { ProjectPath } from "@unitex/project-model"
import { says } from "./diagnostics.ts"
import { TexliveError, type Texlive } from "./texlive.ts"
import { sha256 } from "./sha256.ts"
import * as text from "./text.ts"
import { pathInProject } from "./paths.ts"
import type { Program, Result } from "./program.ts"

const decoder = new TextDecoder()
const encoder = new TextEncoder()
// One pass, including every chapter and index in it.
const budget = 16 * 2 ** 20
/** What one pass can start. The next one goes on with the rest. */
const runs = 16
const auxFiles = 1024
/** Entries of an index, and commands in the auxiliary files. */
const entries = 100_000
const directives = 1_000_000
/** Styles and databases to look for. */
const inputs = 1024
/** The document has more of something than the programs should get. */
class TooMany extends Error {}
type Cached = { key: string; result: Result }
const safe = (path: string) =>
  path.length <= 512 &&
  !path.startsWith("/") &&
  !path.includes("\0") &&
  !path.split("/").includes("..")
const directive = /^\\(citation|bibstyle|bibdata|@input)\{([^}\n]*)\}/gm

interface Line {
  command: string
  value: string
}
/** What the program reads of an auxiliary file and those that it names. */
interface Tree {
  files: Set<string>
  lines: Line[]
  /** Whether the file itself has a `\bibdata`. */
  isOwn: boolean
}

/** The auxiliary files of a run. */
class Auxiliary {
  readonly #files = new Map<string, Line[]>()
  #left = directives

  add(path: string, source: string) {
    const lines = Array.from(
      source.matchAll(directive),
      ([, command, value]): Line => ({ command: command!, value: value! })
    )
    this.#files.set(path, lines)
  }
  get paths() {
    return [...this.#files.keys()]
  }

  /** Never follows a file twice. */
  tree(root: string, home: string): Tree {
    const files = new Set<string>()
    const found: (Line & { isOwn: boolean })[] = []
    const visit = (path: string) => {
      const lines = this.#files.get(path)
      if (!lines || files.has(path)) return
      files.add(path)
      this.#left -= lines.length
      if (this.#left < 0) throw new TooMany()
      for (const line of lines) {
        if (line.command === "@input")
          visit(pathInProject(line.value, home) ?? "")
        else found.push({ ...line, isOwn: path === root })
      }
    }
    visit(root)
    const own = new Set(
      found.filter(({ isOwn }) => isOwn).map(({ command }) => command)
    )
    // With chapterbib, the chapters have their own beside the one for all.
    const lines = found.filter(
      ({ command, isOwn }) =>
        isOwn || command === "citation" || !own.has(command)
    )
    return { files, lines, isOwn: own.has("bibdata") }
  }
}
const has = ({ lines }: Tree, wanted: string) =>
  lines.some(({ command }) => command === wanted)

/** Letters, digits, hyphens and underscores, so it can be part of a file name. */
const safeTag = /^[\p{L}\p{M}\p{N}_-]{1,64}$/u

/**
 * splitidx normally writes tagged entries to one file. Its split option and
 * imakeidx already give us one file per index. Returns the tags that cannot be
 * the name of a file.
 */
function splitIndexes(indexes: Map<string, Uint8Array>, name: string) {
  const refused = new Set<string>()
  const main = indexes.get(name + ".idx")
  const source = decoder.decode(main)
  if (!/^\\indexentry\[/m.test(source)) return refused
  const groups = new Map<string, string[]>()
  for (const [, tag, entry] of source.matchAll(
    /^\\indexentry(?:\[([^\]\n]*)\])?(\{.*)$/gm
  )) {
    if (tag && !safeTag.test(tag)) {
      if (refused.size < 20) refused.add(tag.slice(0, 64))
      continue
    }
    const suffix = tag || "idx"
    const lines = groups.get(suffix) ?? []
    if (lines.length >= entries) throw new TooMany()
    lines.push("\\indexentry" + entry)
    groups.set(suffix, lines)
  }
  indexes.delete(name + ".idx")
  for (const [suffix, lines] of groups)
    indexes.set(
      name + "-" + suffix + ".idx",
      encoder.encode(lines.join("\n") + "\n")
    )
  return refused
}

/** A run that the programs work for. Paths have no slash at the start. */
export interface FinishedRun {
  /** The main file. */
  main: string
  /** Its PDF, log and such have this name. A document can write others. */
  name: string
  /** The files of the project. */
  project: ReadonlyMap<string, Uint8Array>
  /** What the run wrote. */
  written: ReadonlyMap<string, Uint8Array>
  log: string
}

/** BibTeX and MakeIndex, whose results are kept across runs and edits. */
export class References {
  readonly #cache = new Map<string, Cached>()
  readonly #texlive: Texlive
  readonly #run: (job: Program) => Promise<Result>
  constructor(texlive: Texlive, run: (job: Program) => Promise<Result>) {
    this.#texlive = texlive
    this.#run = run
  }

  /**
   * What the programs make of a run, for the next one to read. Null for a file of
   * ours that has to go, because the document no longer needs it.
   */
  async update(
    { main, name: title, project, written, log }: FinishedRun,
    stopped: () => boolean,
    /** Whether to load a program again that could not be loaded. */
    tries = true
  ) {
    const found = new Map<string, Diagnostic>()
    const report = (item: Diagnostic) => {
      if (found.size < 500) found.set(JSON.stringify(item), item)
    }
    const made = new Map<string, Uint8Array | null>()
    let left = budget
    let count = 0
    let asked = 0
    const aux = new Auxiliary()
    const indexes = new Map<string, Uint8Array>()
    const take = (data: Uint8Array | null | undefined) => {
      if (!data) return null
      left -= data.length
      if (left < 0) throw new RangeError()
      return data
    }
    /** The folder of the main file, with a slash at the end. */
    const home = main.slice(0, main.lastIndexOf("/") + 1)
    const name = home + title
    /** As the document names a file of its folder. */
    const fromHome = (path: string) =>
      path.startsWith(home) ? path.slice(home.length) : path
    /** With the path in the project, if it is from there. */
    const input = (file: string) => {
      if (++asked > inputs) throw new TooMany()
      if (file.length > 512 || file.startsWith("/") || file.includes("\0"))
        return null
      const places = [home, ""].map((from) => pathInProject(file, from))
      // biblatex writes this one in every run. The project's may be older.
      const fresh = take(written.get(places[0] ?? ""))
      if (fresh && file.endsWith("-blx.bib")) return { data: fresh, own: null }
      for (const own of places) {
        const data = own && take(project.get(own))
        if (data) return { data, own }
      }
      if (fresh) return { data: fresh, own: null }
      const path = this.#texlive.search(file, "/texmf-dist/")
      const data = path ? take(this.#texlive.read(path)) : null
      return data && { data, own: null }
    }
    /** Without the quotes around names with spaces. */
    const texLog = () => (log.length > budget ? "" : log.replaceAll('"', ""))
    /** What this run had of the results, so that the others can go. */
    const used = new Set<string>()
    /** Whether the project has this .bbl, which then takes the place of ours. */
    const usesOwn = (out: string) => {
      made.set(out, take(project.get(out)))
      // TeX finds the second one by itself.
      return project.has(out) || project.has(fromHome(out))
    }
    /** `names` tells which file of the project the program knows as what. */
    const run = async (
      out: string,
      job: Program,
      names: Map<string, string | null>
    ) => {
      const key = JSON.stringify([
        job.args,
        ...Array.from(job.files, ([path, data]) => [path, sha256(data)]),
      ])
      const old = this.#cache.get(out)
      used.add(out)
      if (old?.key !== key && ++count > runs)
        return report(says("error", text.tooManyFiles(job.name)))
      const known = old?.key === key && !(tries && isUnreachable(old.result))
      const result = known ? old.result : await this.#run(job)
      if (stopped()) return
      if ("error" in result) {
        // A broken style should not consume another five seconds on each pass.
        if (result.error !== text.programStopped(job.name))
          this.#cache.set(out, { key, result })
        return report(says("error", result.error))
      }
      this.#cache.set(out, { key, result })
      const { data, log } = result
      left -= log.length + (data?.length ?? 0)
      if (left < 0) throw new RangeError()
      const files = names.keys()
      const reports =
        job.name === "BibTeX"
          ? parseBibtexLog(log, { files })
          : parseMakeindexLog(
              log.replaceAll("book.idx", () => out.slice(0, -3) + "idx"),
              { files }
            )
      for (const item of reports) {
        const { file } = item
        const own = file?.in === "project" ? names.get(file.path) : undefined
        report({
          ...item,
          ...(job.name === "MakeIndex" && data ? { severity: "warning" } : {}),
          ...(own ? { file: { in: "project", path: own as ProjectPath } } : {}),
          // A file of ours, which says nothing to the user.
          ...(!own && job.name === "BibTeX" ? { file: null, range: null } : {}),
        })
      }
      // Without a word about a mistake, an empty file is no result.
      const isEmpty = log.includes("Nothing written in")
      if (!data?.length && !reports.length && !isEmpty)
        report(says("error", text.programStopped(job.name)))
      if (data) made.set(out, data)
    }
    let program: Program["name"] = "BibTeX"
    const bibliography = async (out: string, { lines }: Tree) => {
      const files = new Map<string, Uint8Array>([
        ["book.aux", new Uint8Array()],
      ])
      const names = new Map<string, string | null>()
      /** Our own names, so that the log tells which of the files it means. */
      const add = (value: string, ending: ".bib" | ".bst") => {
        const found = input(value + ending)
        if (!found) return null
        const alias = "file" + files.size
        files.set(alias + ending, found.data)
        names.set(alias + ending, found.own)
        return alias
      }
      const missing: string[] = []
      let hasDatabase = false
      const body = lines.map(({ command, value }) => {
        if (command === "bibstyle") {
          const style = value.replace(/\.bst$/, "")
          const alias = add(style, ".bst")
          if (!alias) missing.push(style)
          return "\\bibstyle{" + (alias ?? style) + "}"
        }
        if (command !== "bibdata") return `\\${command}{${value}}`
        const databases = value.split(",", inputs + 1).map((item) => {
          const database = item.replace(/\.bib$/, "")
          const alias = add(database, ".bib")
          if (alias && !database.endsWith("-blx")) hasDatabase = true
          return alias ?? database
        })
        return "\\bibdata{" + databases.join(",") + "}"
      })
      // Without a database, a .bbl in the project is all there is.
      if (!hasDatabase && usesOwn(out)) return
      for (const style of missing)
        report(says("error", text.missingBibStyle(style.slice(0, 512))))
      if (missing.length) return
      files.set("book.aux", encoder.encode(body.join("\n") + "\n"))
      await run(out, { name: "BibTeX", files, args: [] }, names)
    }
    try {
      let auxCount = 0
      for (const [file, data] of written) {
        if (!safe(file)) continue
        if (file.endsWith(".aux")) {
          // The main one is there in any case, whenever it was written.
          if (++auxCount <= auxFiles || file === name + ".aux")
            aux.add(file, decoder.decode(take(data)!))
        } else if (file.endsWith(".idx")) {
          program = "MakeIndex"
          indexes.set(file, take(data)!)
          program = "BibTeX"
        }
      }
      const whole = aux.tree(name + ".aux", home)
      /**
       * Commands in an included file are for the document's bibliography, or with
       * chapterbib for the file's own. LaTeX says which one it wanted to read.
       */
      const isWhole =
        has(whole, "bibdata") && (whole.isOwn || asks(texLog(), title + ".bbl"))
      for (const file of aux.paths) {
        if (stopped()) break
        const out = file.slice(0, -3) + "bbl"
        const isMain = file === name + ".aux"
        const tree = isMain ? whole : aux.tree(file, home)
        const isNeeded = isMain
          ? isWhole
          : tree.isOwn &&
            has(tree, "bibstyle") &&
            (whole.isOwn || !isWhole || !whole.files.has(file))
        if (!isNeeded) {
          // Only Biber could make it, or the document itself reads one.
          if (isMain) usesOwn(out)
          continue
        }
        if (auxCount > auxFiles)
          report(says("error", text.tooManyFiles(program)))
        await bibliography(out, tree)
      }
      program = "MakeIndex"
      const source = indexes.size ? commandsIn(texLog()) : ""
      // Around names with spaces.
      const commands = source.replaceAll('"', "").split("\n")
      for (const tag of splitIndexes(indexes, name))
        report(says("warning", text.indexTag(tag)))
      indexesLoop: for (const [file, bytes] of indexes) {
        if (stopped()) break
        const command = commands.find((line) =>
          line.endsWith(" " + fromHome(file))
        )
        const words =
          command?.slice(0, -fromHome(file).length).trim().split(/\s+/) ?? []
        const args: string[] = []
        const files = new Map([["book.idx", bytes]])
        const names = new Map<string, string | null>()
        let skip = words.length > 0 && words[0] !== "makeindex"
        for (let i = 1; i < words.length; i++) {
          const flag = words[i]!
          if (/^-[cglqrLT]+$/.test(flag)) args.push(flag)
          else if (flag === "-s" && i + 1 < words.length) {
            const style = words[++i]!.replace(/\.ist$/, "")
            const found = input(style + ".ist")
            if (!found) {
              report(says("error", text.missingIndexStyle(style.slice(0, 512))))
              continue indexesLoop
            }
            files.set("book.ist", found.data)
            names.set("book.ist", found.own)
            args.push("-s", "book.ist")
          } else skip = true
        }
        if (skip) {
          report(says("warning", text.needsProgram("index")))
          continue
        }
        const job: Program = { name: "MakeIndex", files, args }
        await run(file.slice(0, -3) + "ind", job, names)
      }
    } catch (error) {
      if (error instanceof TexliveError) report(says("error", text.unreachable))
      else if (error instanceof TooMany)
        report(says("error", text.tooManyFiles(program)))
      else if (error instanceof RangeError)
        report(says("error", text.programMemory(program)))
      else throw error
    }
    for (const out of this.#cache.keys())
      if (!used.has(out)) this.#cache.delete(out)
    return { made, diagnostics: [...found.values()] }
  }
}

const isUnreachable = (result: Result) =>
  "error" in result && result.error === text.unreachable

/** Whether LaTeX read a file, or missed it. */
const asks = (log: string, file: string) =>
  log.includes("/" + file) || log.includes(" " + file)

/** What imakeidx says at the end of a run whose commands are not recorded. */
const commandsIn = (log: string) =>
  Array.from(
    log.matchAll(/^\(imakeidx\) +`(.+\.idx"?)'/gm),
    ([, command]) => command!
  ).join("\n")
