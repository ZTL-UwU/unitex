import { escapeMarkdown, plainText, shorten } from "./plain-text.ts"
import {
  lookAhead,
  scanTex,
  type Definition,
  type TexBlock,
  type TexFact,
} from "./scan-tex.ts"
import type { BibEntry } from "./scan-bib.ts"

export interface Label {
  name: string
  at: number
  /** What it stands for, such as "Figure" or "Section". */
  kind: string
  /** The caption, title or formula near it, as plain text. Not kept. */
  about(): string
}

export interface FileUse {
  command: string
  path: string
}

export interface Named {
  name: string
  at: number
  text: string
}

export interface EnvironmentEdge {
  isEnd: boolean
  at: number
  until: number
  name: string
}

/** Environments whose text is a formula. */
const maths =
  /^(?:equation|align|alignat|flalign|gather|multline|eqnarray|math|displaymath|dmath|IEEEeqnarray|xalignat|subequations|split|aligned|gathered|cases|dcases|[pbvBV]?matrix|smallmatrix|array)\*?$/
export const isMaths = (environment: string) => maths.test(environment)

/** What one file says, kept up to date with its text. */
export class TexFile {
  text = ""
  #blocks: TexBlock[] = []
  readonly labels: Label[] = []
  readonly references: string[] = []
  readonly citations: string[] = []
  readonly entries: BibEntry[] = []
  readonly files: FileUse[] = []
  readonly folders: string[] = []
  readonly packages: string[] = []
  readonly classes: string[] = []
  readonly commands: Definition[] = []
  readonly environments: Definition[] = []
  readonly colors: Named[] = []
  readonly terms: Named[] = []
  readonly edges: EnvironmentEdge[] = []
  readonly verbatim: { at: number; until: number }[] = []

  constructor(text: string) {
    this.update(text)
  }

  /** Reads only what has changed. Returns whether anything has. */
  update(text: string): boolean {
    const old = this.text
    if (text === old) return false
    this.text = text
    const blocks = this.#blocks

    const shorter = Math.min(old.length, text.length)
    let same = 0
    while (same < shorter && old.charCodeAt(same) === text.charCodeAt(same)) {
      same++
    }
    let sameEnd = 0
    while (
      sameEnd < shorter - same &&
      old.charCodeAt(old.length - 1 - sameEnd) ===
        text.charCodeAt(text.length - 1 - sameEnd)
    ) {
      sameEnd++
    }

    const kept: TexBlock[] = []
    let from = 0
    for (const block of blocks) {
      if (block.isOpen || from + block.length + lookAhead > same) break
      kept.push(block)
      from += block.length
    }
    /** Where blocks start that nothing has changed in, as in the new text. */
    const starts = new Map<number, number>()
    const moved = text.length - old.length
    for (let i = 0, at = 0; i < blocks.length; i++) {
      if (at >= old.length - sameEnd) starts.set(at + moved, i)
      at += blocks[i]!.length
    }
    const read = scanTex(text, from, (at) => starts.has(at))
    const end = read.reduce((sum, { length }) => sum + length, from)
    const rest = end < text.length ? blocks.slice(starts.get(end)) : []
    this.#blocks = [...kept, ...read, ...rest]
    this.#collect()
    return true
  }

  #collect() {
    for (const value of Object.values(this)) {
      if (Array.isArray(value)) value.length = 0
    }
    let base = 0
    let section = ""
    const open: { name: string; at: number; caption?: string }[] = []
    const addLabel = (name: string, at: number) => {
      const around = open.findLast(({ name }) => name !== "document")
      if (!around) {
        const title = section
        const about = () => plainText(title, 80)
        this.labels.push({ name, at, kind: title && "Section", about })
      } else if (isMaths(around.name)) {
        const about = () => this.#formulaAt(at, around.at)
        this.labels.push({ name, at, kind: "Equation", about })
      } else {
        // Asked later, because the caption can come behind the label.
        const about = () =>
          around.caption === undefined
            ? this.#textAfter(at)
            : plainText(around.caption, 80)
        this.labels.push({ name, at, kind: titleCase(around.name), about })
      }
    }

    const add = (fact: TexFact) => {
      const at = base + fact.at
      switch (fact.type) {
        case "section":
          section = fact.title
          return
        case "begin":
        case "end": {
          const isEnd = fact.type === "end"
          const { name } = fact
          this.edges.push({ isEnd, at, until: base + fact.until, name })
          if (!isEnd) open.push({ name, at: base + fact.until })
          else if (open.at(-1)?.name === name) open.pop()
          return
        }
        case "caption": {
          const around = open.at(-1)
          if (around) around.caption = fact.text
          return
        }
        case "label":
          return addLabel(fact.name, at)
        case "verbatim":
          this.verbatim.push({ at, until: base + fact.until })
          return
        case "reference":
          this.references.push(...fact.keys)
          return
        case "citation":
          this.citations.push(...fact.keys)
          return
        case "entry": {
          const { key, text } = fact
          const fields = () => new Map([["text", text]])
          this.entries.push({ key, at, kind: "bibitem", fields })
          return
        }
        case "file":
          this.files.push(fact)
          return
        case "folders":
          this.folders.push(...fact.paths)
          return
        case "package":
          this.packages.push(...fact.names)
          return
        case "class":
          this.classes.push(...fact.names)
          return
        case "color":
          this.colors.push({ name: fact.name, at, text: fact.text })
          return
        case "term":
          this.terms.push({ name: fact.name, at, text: fact.text })
          return
        case "command":
          this.commands.push({ ...fact, at })
          return
        case "environment":
          this.environments.push({ ...fact, at })
      }
    }
    for (const { length, facts } of this.#blocks) {
      for (const fact of facts) add(fact)
      base += length
    }
  }

  /** The row of the formula that the label is in. */
  #formulaAt(at: number, from: number): string {
    const start = Math.max(from, at - 400)
    const before = this.text.slice(start, at)
    const after = this.text.slice(at, at + 400)
    const row =
      before.slice(before.lastIndexOf("\\\\") + 1).replace(/^\\/, "") +
      after.split(/\\\\|\\end\s*\{(?:equation|align|gather|multline)/, 1)[0]!
    return shorten(
      row.replace(/\\(?:label|tag)\*?\{[^}]*\}|\\(?:notag|nonumber)\b|&/g, " "),
      80
    )
  }

  /** The first words behind a label, as in a theorem or a list. */
  #textAfter(at: number): string {
    const rest = this.text.slice(at, at + 400)
    const text = rest.slice(rest.indexOf("}") + 1)
    return plainText(text.split(/\n\s*\n|\\(?:end|item|begin)\b/, 1)[0]!, 80)
  }

  /** Whether nothing at `offset` is LaTeX. */
  isVerbatim(offset: number): boolean {
    return this.verbatim.some(
      ({ at, until }) => at <= offset && offset <= until
    )
  }

  lineOf(offset: number): number {
    let line = 1
    for (let at = -1; ; line++) {
      at = this.text.indexOf("\n", at + 1)
      if (at < 0 || at >= offset) return line
    }
  }
}

const titleCase = (name: string) =>
  name.charAt(0).toUpperCase() + name.slice(1).replace(/\*$/, "")

/** For an explanation: `Figure: Salinity over time`. */
export const describeLabel = ({ kind, about }: Label) =>
  [kind, about()].filter(Boolean).map(escapeMarkdown).join(": ")
