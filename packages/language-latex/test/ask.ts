import type { CommandInfo } from "@unitex/compiler-api"
import type { Completion, TextPlace } from "@unitex/editor/services"
import type { ProjectPath } from "@unitex/project-model"

import {
  createLatexLanguage,
  type LatexLanguage,
  type LatexServer,
} from "../src/index.ts"

export type Files = Record<string, string | null>

/** A project whose files can change. `|` marks the caret. */
export class TestProject {
  readonly files: Files
  engine: CommandInfo[] = []
  readonly language: LatexLanguage

  constructor(files: Files = {}, server?: LatexServer) {
    this.files = files
    this.language = createLatexLanguage({
      files: () =>
        Object.entries(this.files).map(([path, text]) => ({
          path: path as ProjectPath,
          text: () => text,
        })),
      engineCommands: () => this.engine,
      server,
    })
  }

  place(marked: string, path = "main.tex"): TextPlace {
    const offset = marked.indexOf("|")
    if (offset < 0) throw new Error("No caret")
    const text = marked.slice(0, offset) + marked.slice(offset + 1)
    this.files[path] = text
    const before = text.slice(0, offset).split("\n")
    return {
      path: path as ProjectPath,
      line: before.length,
      column: before.at(-1)!.length + 1,
      lineText: text.split("\n")[before.length - 1]!,
      text: () => text,
    }
  }

  /** What the list shows at the caret, best first. Null if it stays closed. */
  async list(marked: string, path?: string): Promise<Completion[] | null> {
    const place = this.place(marked, path)
    const language = path?.endsWith(".bib") ? "bibtex" : "latex"
    const service = this.language.services.find((s) => s.language === language)!
    const signal = new AbortController().signal
    const answer = await service.complete!(place, signal)
    if (!answer) return null
    const word = place.lineText.slice(
      (answer.from ?? place.column) - 1,
      place.column - 1
    )
    const typed = word.toLowerCase()
    return answer.items
      .filter(({ filter, label }) =>
        `\0${(filter ?? label).slice(0, 128).toLowerCase()}`
          .split(/(?<=[\0\s:_{])/)
          .some((_, i, all) =>
            all.slice(i).join("").replace(/^\0/, "").startsWith(typed)
          )
      )
      .sort((a, b) => {
        // Monaco puts what is typed in full first.
        const isWhole = (item: Completion) =>
          (item.filter ?? item.label) === word
        const order = Number(isWhole(b)) - Number(isWhole(a))
        return order || ((a.sort ?? a.label) < (b.sort ?? b.label) ? -1 : 1)
      })
  }

  async labels(marked: string, path?: string): Promise<string[] | null> {
    const items = await this.list(marked, path)
    return items && items.map(({ label }) => label)
  }

  /** The text after taking an item, the first if none is named. */
  async accept(marked: string, label?: string, path?: string) {
    const items = (await this.list(marked, path)) ?? []
    const item = label ? items.find((item) => item.label === label) : items[0]
    if (!item) throw new Error(`Not in the list: ${label}`)
    const place = this.place(marked, path)
    const service = this.language.services.find(
      ({ language }) =>
        language === (path?.endsWith(".bib") ? "bibtex" : "latex")
    )!
    const answer = await service.complete!(place, new AbortController().signal)
    const { from = place.column, to = place.column } = answer!
    const lines = place.text().split("\n")
    const line = lines[place.line - 1]!
    const insert = item.insert ?? item.label
    lines[place.line - 1] =
      line.slice(0, from - 1) +
      (item.isSnippet ? expand(insert) : `${insert}|`) +
      line.slice(to - 1)
    return lines.join("\n")
  }

  async explain(marked: string, path?: string): Promise<string[] | null> {
    const place = this.place(marked, path)
    const language = path?.endsWith(".bib") ? "bibtex" : "latex"
    const service = this.language.services.find((s) => s.language === language)!
    const answer = await service.explain!(place, new AbortController().signal)
    return answer && answer.blocks
  }
}

/** A snippet as Monaco inserts it, with the caret at the first place. */
function expand(snippet: string): string {
  const first = snippet.includes("$1") ? "$1" : "$0"
  let hasCaret = false
  return snippet.replace(
    /\\([\\$}])|\$\d/g,
    (found, sign: string | undefined) => {
      if (sign) return sign
      if (found !== first || hasCaret) return ""
      hasCaret = true
      return "|"
    }
  )
}
