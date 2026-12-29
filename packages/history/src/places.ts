import type { ProjectPath } from "@unitex/project-model"

import { onOneLine } from "./words.ts"

/** What a text says about the document: its headings and the files it uses. */

export interface Heading {
  /** Where its line begins. */
  at: number
  /** Null where a part without a heading begins. */
  text: string | null
}

const isLatex = (path: string) => /\.(?:tex|ltx)$/i.test(path)
const isTypst = (path: string) => /\.typ$/i.test(path)

export function headingsOf(path: string, text: string): Heading[] {
  if (isTypst(path)) {
    return Array.from(text.matchAll(/^[^\S\n]*=+[^\S\n]+(.+)$/gm), (match) => ({
      at: match.index,
      text: onOneLine(match[1]!.replace(/<[\w:.-]+>\s*$/, "")),
    })).filter((heading) => heading.text)
  }
  if (!isLatex(path)) return []
  const headings: Heading[] = []
  const pattern =
    /\\(?:(?:part|chapter|(?:sub)*section|(?:sub)?paragraph)\*?\s*(?=[[{])|(begin|end)\s*\{abstract\})/g
  for (const match of text.matchAll(pattern)) {
    const at = text.lastIndexOf("\n", match.index) + 1
    if (isTexComment(text, match.index)) continue
    const after = match.index + match[0].length
    const title = match[1]
      ? match[1] === "begin"
        ? "Abstract"
        : null
      : plainTitle(texArgument(text, after))
    if (title !== "") headings.push({ at, text: title })
  }
  return headings
}

/** What is in the braces, after an optional argument. */
function texArgument(text: string, at: number): string {
  const end = Math.min(text.length, at + 1000)
  if (text[at] === "[") {
    at = text.indexOf("]", at) + 1
    if (at === 0) return ""
  }
  while (at < end && /\s/.test(text[at]!)) at++
  if (text[at] !== "{") return ""
  let depth = 0
  for (let i = at; i < end; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === "{") depth++
    else if (text[i] === "}" && --depth === 0) return text.slice(at + 1, i)
  }
  return ""
}

const plainTitle = (source: string) =>
  onOneLine(
    source
      .replace(/\\(?:label|index|footnote|thanks)\s*\{[^{}]*\}/g, "")
      .replace(/\\\\|~/g, " ")
      .replace(/\\([&%#_$ ])/g, "$1")
      .replace(/\\[A-Za-z]+\*?\s*/g, "")
      .replace(/[{}$]/g, "")
  )

function isTexComment(text: string, at: number): boolean {
  const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at)
  return /(?:^|[^\\])(?:\\\\)*%/.test(line)
}

/** Another file that a text asks for. */
export interface Reference {
  /** Belongs to the text itself, for the order of reading. */
  isRead: boolean
  /** Without the folder where the search begins. The first is as written. */
  names: string[]
}

export interface References {
  files: Reference[]
  /** Where the project looks for pictures too. */
  folders: string[]
}

const pictures = ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps", ".PDF", ".PNG"]
/** What LaTeX adds to a name. `lists` can name several files at once. */
const texCommands: Record<
  string,
  { endings: string[]; isRead?: true; lists?: true }
> = {
  input: { endings: ["", ".tex"], isRead: true },
  include: { endings: [".tex"], isRead: true },
  subfile: { endings: ["", ".tex"], isRead: true },
  subfileinclude: { endings: ["", ".tex"], isRead: true },
  bibliography: { endings: [".bib", ""], isRead: true, lists: true },
  addbibresource: { endings: [""] },
  includegraphics: { endings: pictures },
  includepdf: { endings: pictures },
  includesvg: { endings: ["", ".svg"] },
  lstinputlisting: { endings: [""] },
  verbatiminput: { endings: [""] },
  usepackage: { endings: [".sty"], lists: true },
  RequirePackage: { endings: [".sty"], lists: true },
  documentclass: { endings: [".cls"] },
  LoadClass: { endings: [".cls"] },
  bibliographystyle: { endings: [".bst"] },
}
const texReference = new RegExp(
  `\\\\(?:(${Object.keys(texCommands).join("|")}|graphicspath)\\*?` +
    String.raw`\s*(?:\[[^\]]*\]\s*)?\{((?:[^{}]|\{[^{}]*\})*)\}|(input)[ \t]+([^\s{}\\%]+))`,
  "g"
)
const typstReference =
  /#?\b(?:(include|import)\s*("[^"\n]*")|(?:image|read|bibliography|csv|json|yaml|toml|xml|cbor|plugin)\s*\(\s*\(?((?:\s*"[^"\n]*"\s*,?)+))/g

export function referencesOf(path: string, text: string): References {
  const files: Reference[] = []
  const folders: string[] = []
  if (isTypst(path)) {
    const source = text.replace(/\/\*[^]*?\*\//g, "")
    for (const match of source.matchAll(typstReference)) {
      const line = source.slice(
        source.lastIndexOf("\n", match.index) + 1,
        match.index
      )
      if (/(?:^|[^:])\/\//.test(line)) continue
      for (const [, name] of (match[2] ?? match[3]!).matchAll(/"([^"]+)"/g)) {
        // `@preview/...` is a package.
        if (name!.startsWith("@")) continue
        files.push({ isRead: match[1] !== undefined, names: [name!] })
      }
    }
  } else if (/\.(?:tex|ltx|sty|cls|tikz)$/i.test(path)) {
    for (const match of text.matchAll(texReference)) {
      if (isTexComment(text, match.index)) continue
      const command = match[1] ?? match[3]!
      const argument = match[2] ?? match[4]!
      if (command === "graphicspath") {
        for (const [, folder] of argument.matchAll(/\{([^{}]*)\}/g)) {
          folders.push(folder!.replace(/\/*$/, "/"))
        }
        continue
      }
      const { endings, isRead = false, lists } = texCommands[command]!
      for (const written of lists ? argument.split(",") : [argument]) {
        const name = written.trim().replace(/^"(.*)"$/, "$1")
        // One that is put together by a command cannot be known.
        if (!name || /[\\#]/.test(name)) continue
        files.push({ isRead, names: endings.map((ending) => name + ending) })
      }
    }
  }
  return { files, folders }
}

/** Where a file can be, best first. */
export function pathsOf(
  { names }: Reference,
  by: string,
  main: string,
  folders: readonly string[]
): string[] {
  const own = folderOf(by)
  const starts = isTypst(by) ? [own] : [folderOf(main), "", own, ...folders]
  const paths = new Set<string>()
  for (const start of starts) {
    for (const name of names) {
      const path = name.startsWith("/")
        ? isTypst(by) && joinPath(name)
        : joinPath(start + name)
      if (path) paths.add(path)
    }
  }
  return [...paths]
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1)

function joinPath(path: string): string | null {
  const names: string[] = []
  for (const name of path.split("/")) {
    if (name === "" || name === ".") continue
    if (name !== "..") names.push(name)
    else if (names.pop() === undefined) return null
  }
  return names.join("/").normalize("NFC")
}

/** The main file, what it reads in the order of reading, and then the rest. */
export function readingOrder<Id>(
  files: ReadonlyMap<Id, { path: ProjectPath }>,
  main: Id | null,
  references: (id: Id) => References
): Id[] {
  const byPath = new Map<string, Id>()
  for (const [id, { path }] of files) byPath.set(path, id)
  const mainPath = main === null ? "" : files.get(main)!.path
  const order = new Set<Id>()
  const visit = (id: Id) => {
    if (order.has(id)) return
    order.add(id)
    for (const reference of references(id).files) {
      if (!reference.isRead) continue
      const paths = pathsOf(reference, files.get(id)!.path, mainPath, [])
      const path = paths.find((path) => byPath.has(path))
      if (path !== undefined) visit(byPath.get(path)!)
    }
  }
  if (main !== null) visit(main)
  const rest = [...files].sort(([, a], [, b]) => (a.path < b.path ? -1 : 1))
  for (const [id] of rest) order.add(id)
  return [...order]
}
