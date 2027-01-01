import type { ProjectPath } from "@unitex/project-model"

import { scanBib, type BibEntry } from "./scan-bib.ts"
import type { Definition } from "./scan-tex.ts"
import { TexFile, type Label, type Named } from "./tex-file.ts"

export interface ProjectText {
  path: ProjectPath
  /** Null if the file is not text. Only called for files that LaTeX reads. */
  text(): string | null
}

export const isTex = (path: string) =>
  /\.(?:tex|ltx|latex|sty|cls|clo|def|cfg|tikz|pgf|bbl)$/i.test(path)
const isBib = (path: string) => /\.bib$/i.test(path)

interface BibFile {
  text: string
  entries: BibEntry[]
}

/** Something, and the file it is in. */
export type InFile<T> = T & { path: ProjectPath }

/**
 * What the files of a project say. Nothing happens when they change: they are
 * read again when someone asks, and only what is new in them.
 */
export class ProjectIndex {
  readonly #texts: () => Iterable<ProjectText>
  readonly #tex = new Map<ProjectPath, TexFile>()
  readonly #bib = new Map<ProjectPath, BibFile>()
  paths: readonly ProjectPath[] = []

  constructor(texts: () => Iterable<ProjectText>) {
    this.#texts = texts
  }

  /** Reads what is new. `current` is the newest text of the file in use. */
  update(current?: { path: ProjectPath; text: string }): void {
    const paths: ProjectPath[] = []
    for (const { path, text } of this.#texts()) {
      paths.push(path)
      const isWanted = isTex(path) || isBib(path)
      if (!isWanted) continue
      const now = path === current?.path ? current.text : text()
      if (now === null) {
        this.#tex.delete(path)
        this.#bib.delete(path)
      } else if (isTex(path)) {
        const known = this.#tex.get(path)
        if (known) known.update(now)
        else this.#tex.set(path, new TexFile(now))
      } else if (this.#bib.get(path)?.text !== now) {
        this.#bib.set(path, { text: now, entries: scanBib(now) })
      }
    }
    this.paths = paths
    const there = new Set(paths)
    for (const files of [this.#tex, this.#bib]) {
      for (const path of files.keys()) if (!there.has(path)) files.delete(path)
    }
  }

  file(path: ProjectPath): TexFile | null {
    return this.#tex.get(path) ?? null
  }

  #all<T extends object>(pick: (file: TexFile) => readonly T[]): InFile<T>[] {
    return [...this.#tex].flatMap(([path, file]) =>
      pick(file).map((item) => ({ ...item, path }))
    )
  }
  #strings(pick: (file: TexFile) => readonly string[]): Set<string> {
    return new Set([...this.#tex.values()].flatMap(pick))
  }

  labels = (): InFile<Label>[] => this.#all(({ labels }) => labels)
  commands = (): InFile<Definition>[] => this.#all(({ commands }) => commands)
  environments = (): InFile<Definition>[] =>
    this.#all(({ environments }) => environments)
  colors = (): InFile<Named>[] => this.#all(({ colors }) => colors)
  terms = (): InFile<Named>[] => this.#all(({ terms }) => terms)
  /** Keys that the text refers to, whether they exist or not. */
  references = () => this.#strings(({ references }) => references)
  citations = () => this.#strings(({ citations }) => citations)
  packages = () => this.#strings(({ packages }) => packages)
  classes = () => this.#strings(({ classes }) => classes)
  /** Of `\graphicspath`. */
  folders = () => this.#strings(({ folders }) => folders)
  /** Files read by one of these commands, as written there. */
  filesOf(...commands: string[]): Set<string> {
    return this.#strings(({ files }) =>
      files
        .filter(({ command }) => commands.includes(command))
        .map(({ path }) => path)
    )
  }

  /** The bibliography. The first of several with the same key counts. */
  entries(): InFile<BibEntry>[] {
    const byKey = new Map<string, InFile<BibEntry>>()
    const add = (path: ProjectPath, entries: readonly BibEntry[]) => {
      for (const entry of entries) {
        if (!byKey.has(entry.key)) byKey.set(entry.key, { ...entry, path })
      }
    }
    // A `.bbl` file is made of the others, and says less.
    for (const [path, { entries }] of this.#bib) add(path, entries)
    for (const [path, { entries }] of this.#tex) add(path, entries)
    return [...byKey.values()]
  }

  lineOf(path: ProjectPath, offset: number): number {
    const file = this.#tex.get(path)
    if (file) return file.lineOf(offset)
    const text = this.#bib.get(path)?.text ?? ""
    return text.slice(0, offset).split("\n").length
  }
}
