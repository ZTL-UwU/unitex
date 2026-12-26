import type { Diagnostic } from "@unitex/compiler-api"
import { parseBibtexLog } from "@unitex/compiler-node/latex-log"
import type { FileContent, ProjectPath } from "@unitex/project-model"

import type { BibtexFiles } from "@unitex/bibtex"
import type { BibliographyRequest } from "./hooks.ts"
import * as text from "./text.ts"

export type ProjectFiles = ReadonlyMap<ProjectPath, FileContent>

export interface BibliographyTools {
  bibtex(files: BibtexFiles): Promise<BibtexFiles>
  /** A `.bst` file from the app or the package bundle. Null if neither has it. */
  style(name: string): Promise<Uint8Array | null>
}

/** How long to wait before asking for something again that did not load. */
export const retryMs = 30_000

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const bytesOf = (content: FileContent) =>
  content.kind === "text" ? encoder.encode(content.text) : content.bytes

/** Runs BibTeX when what goes into it has changed. */
export class Bibliography {
  readonly #tools: BibliographyTools
  readonly #styles = new Map<string, Uint8Array>()
  /** What the last run read. */
  #inputs: (string | FileContent | undefined)[] = []
  /** When to run again although nothing changed. */
  #retryAt = Infinity
  #made: string | null = null
  #diagnostics: Diagnostic[] = []

  constructor(tools: BibliographyTools) {
    this.#tools = tools
  }

  get diagnostics(): readonly Diagnostic[] {
    return this.#diagnostics
  }

  /** The `.bbl` file that LaTeX should read: ours, or else the project's. */
  text(files: ProjectFiles, job: string): string {
    if (this.#made !== null) return this.#made
    const own = files.get(`${job}.bbl` as ProjectPath)
    return own ? decoder.decode(bytesOf(own)) : ""
  }

  /** Returns whether `text` changed. */
  async update(
    request: BibliographyRequest | null,
    files: ProjectFiles,
    job: string
  ): Promise<boolean> {
    const before = this.text(files, job)
    const file = (path: string) => files.get(path as ProjectPath)
    // Without a `.bib` file, a `.bbl` in the project is all there is.
    const isOurs =
      request !== null &&
      // From biblatex. Its files are not ours to make.
      request.style !== "biblatex" &&
      (request.data.some((name) => file(`${name}.bib`)) || !file(`${job}.bbl`))
    if (!isOurs) {
      this.#inputs = []
      this.#made = null
      this.#diagnostics = []
      return this.text(files, job) !== before
    }

    const { style, data, citations, elsewhere } = request
    const ownStyle = file(`${style}.bst`)
    const databases = data.map((name) => file(`${name}.bib`))
    const inputs = [
      JSON.stringify(request),
      ...[ownStyle, ...databases].map((content) =>
        content?.kind === "text" ? content.text : content
      ),
    ]
    if (
      Date.now() < this.#retryAt &&
      inputs.length === this.#inputs.length &&
      inputs.every((input, i) => input === this.#inputs[i])
    ) {
      return false
    }

    const aux = [
      ...citations.map((keys) => `\\citation{${keys}}`),
      `\\bibstyle{${style}}`,
      `\\bibdata{${data.join(",")}}`,
      "",
    ].join("\n")
    const input: BibtexFiles = new Map([["bib.aux", encoder.encode(aux)]])
    data.forEach((name, i) => {
      const text = elsewhere[name]
      if (databases[i]) input.set(`${name}.bib`, bytesOf(databases[i]))
      else if (text) input.set(`${name}.bib`, encoder.encode(text))
    })

    this.#diagnostics = []
    let isStyleMissing = false
    if (ownStyle) input.set(`${style}.bst`, bytesOf(ownStyle))
    else {
      try {
        const found =
          this.#styles.get(style) ?? (await this.#tools.style(`${style}.bst`))
        if (found) {
          this.#styles.set(style, found)
          input.set(`${style}.bst`, found)
        }
      } catch {
        isStyleMissing = true
        this.#report(text.styleUnreachable(style))
      }
    }
    if (!isStyleMissing) {
      try {
        const output = await this.#tools.bibtex(input)
        this.#made = decoder.decode(output.get("bib.bbl"))
        const log = decoder.decode(output.get("bib.blg"))
        this.#diagnostics = parseBibtexLog(log, {
          files: files.keys(),
        }).map((item) =>
          // A file of ours, which says nothing to the user.
          item.file?.in === "toolchain"
            ? { ...item, file: null, range: null }
            : item
        )
      } catch {
        this.#report(text.bibtexStopped)
      }
    }
    this.#inputs = inputs
    this.#retryAt = isStyleMissing ? Date.now() + retryMs : Infinity
    return this.text(files, job) !== before
  }

  #report(message: string) {
    this.#diagnostics.push({
      severity: "error",
      message,
      file: null,
      range: null,
      hints: [],
    })
  }
}
