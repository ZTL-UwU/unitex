import type {
  FileChange,
  FileContent,
  ProjectPath,
} from "@unitex/project-model"

import type { EngineBindings, SourceVersion } from "./types.ts"

/** TeX reads these line by line, so that an edit keeps what is before it. */
const isLines = (path: string) => /\.(?:tex|ltx|tikz|pgf)$/i.test(path)

/** What a run of the document writes and the next one reads or replaces. */
const output =
  /^(?:aux|log|pdf|out|toc|lof|lot|nav|snm|vrb|bcf|idx|ilg|blg|run\.xml|synctex(?:\.gz)?|fls|fdb_latexmk)$/

/** A file of which any change matters to whoever has opened it. */
export const wholeFile = (bytes: Uint8Array): SourceVersion => ({
  byteInput: true,
  bytes,
  starts: [],
})

/** The files that the user has, as the engine takes them. */
export class ProjectFiles {
  /** The path of the main file without its extension. */
  readonly #name: string
  readonly #source: EngineBindings["source"]
  readonly #files = new Map<ProjectPath, FileContent>()
  readonly #versions = new Map<string, SourceVersion>()
  /** Text files that TeX does not read line by line. */
  readonly #notLines = new Set<string>()

  constructor(
    name: string,
    source: EngineBindings["source"],
    files: Iterable<readonly [ProjectPath, FileContent]>
  ) {
    this.#name = name
    this.#source = source
    for (const [path, content] of files) this.#write(path, content)
  }

  get files(): ReadonlyMap<ProjectPath, FileContent> {
    return this.#files
  }

  /** Returns the paths of the files that are different now. */
  apply(changes: readonly FileChange[]): ProjectPath[] {
    const last = new Map(changes.map((change) => [change.path, change]))
    const changed: ProjectPath[] = []
    for (const [path, change] of last) {
      const old = this.#files.get(path)
      if (change.type === "delete") {
        if (!old) continue
        this.#files.delete(path)
        this.#versions.delete(path)
      } else {
        if (old && isSame(old, change.content)) continue
        this.#write(path, change.content)
      }
      changed.push(path)
    }
    return changed
  }

  /** From now on not line by line. False if there is nothing to change. */
  readWhole(path: ProjectPath): boolean {
    const content = this.#files.get(path)
    if (!content || this.#notLines.has(path)) return false
    this.#notLines.add(path)
    this.#write(path, content)
    return true
  }

  /** The file as a run finds it, unless only runs should write it. */
  input = (path: string): SourceVersion | undefined =>
    this.#isOutput(path) ? undefined : this.#versions.get(path)

  /** What a run finds in its folder: `made` by earlier ones comes first. */
  inputs(made: ReadonlyMap<string, SourceVersion>): Map<string, SourceVersion> {
    const all = new Map<string, SourceVersion>()
    for (const [path, version] of this.#versions)
      if (!this.#isOutput(path)) all.set(path, version)
    for (const [path, version] of made)
      if (!this.#isInFile(path)) all.set(path, version)
    return all
  }

  /** The folder that a run made it in can be a file of the project by now. */
  #isInFile(path: string): boolean {
    const end = path.lastIndexOf("/")
    if (end < 0) return false
    const parent = path.slice(0, end)
    return this.#files.has(parent as ProjectPath) || this.#isInFile(parent)
  }

  bytes = (): Map<string, Uint8Array> =>
    new Map(Array.from(this.#versions, ([path, { bytes }]) => [path, bytes]))

  #write(path: ProjectPath, content: FileContent) {
    this.#files.set(path, content)
    const isText = content.kind === "text"
    const bytes = isText
      ? new TextEncoder().encode(content.text)
      : content.bytes
    this.#versions.set(
      path,
      isText && isLines(path) && !this.#notLines.has(path)
        ? this.#source(bytes)
        : wholeFile(bytes)
    )
  }

  #isOutput = (path: string) =>
    path.startsWith(`${this.#name}.`) &&
    output.test(path.slice(this.#name.length + 1))
}

const isSame = (a: FileContent, b: FileContent) =>
  a.kind === "text"
    ? b.kind === "text" && a.text === b.text
    : b.kind === "binary" && a.hash === b.hash
