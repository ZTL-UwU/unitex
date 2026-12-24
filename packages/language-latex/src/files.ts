import type { Completion } from "@unitex/editor/services"

import type { ProjectIndex } from "./project-index.ts"

interface FileKind {
  files: RegExp
  /** What LaTeX adds by itself. */
  leaveOut?: RegExp
}

const tex: FileKind = { files: /\.(?:tex|tikz|pgf)$/i, leaveOut: /\.tex$/ }
const bib: FileKind = { files: /\.bib$/i }
const code: FileKind = {
  files:
    /\.(?!tex$|bib$|pdf$|png$|jpe?g$|sty$|cls$|bst$|bbl$|ttf$|otf$|zip$)\w+$/i,
}
const kinds: Record<string, FileKind> = {
  input: tex,
  include: tex,
  includeonly: tex,
  subfile: tex,
  subfileinclude: tex,
  // A picture can exist as both PDF and PNG, so its extension says which.
  includegraphics: { files: /\.(?:pdf|png|jpe?g|eps)$/i },
  includesvg: { files: /\.svg$/i, leaveOut: /\.svg$/ },
  includepdf: { files: /\.pdf$/i },
  bibliography: { ...bib, leaveOut: /\.bib$/ },
  addbibresource: bib,
  lstinputlisting: code,
  inputminted: code,
  verbatiminput: code,
  VerbatimInput: code,
}

export const takesFile = (command: string) => Object.hasOwn(kinds, command)

/**
 * The files that fit, as LaTeX looks for them: from the folder of the main
 * file, which is the top of the project for all that we build.
 */
export function fileItems(
  command: string,
  typed: string,
  index: ProjectIndex,
  current: string
): Completion[] {
  const { files, leaveOut } = kinds[command]!
  const folders =
    command === "includegraphics"
      ? [...index.folders()].map((folder) =>
          `${folder}/`.replace(/^\.\//, "").replace(/\/+$/, "/")
        )
      : []
  const isRelative = typed.startsWith("./")
  const used = index.filesOf(command)
  const items = index.paths
    .filter((path) => files.test(path) && path !== current)
    .map((path) => {
      const folder = folders.find((folder) => path.startsWith(folder)) ?? ""
      const name = path.slice(folder.length)
      const label = leaveOut ? name.replace(leaveOut, "") : name
      return { path, label: isRelative ? `./${label}` : label }
    })
  // What is not in the text yet is more likely to be meant.
  const isUsed = ({ path, label }: { path: string; label: string }) =>
    used.has(label) || used.has(path)
  return items
    .sort((a, b) => Number(isUsed(a)) - Number(isUsed(b)))
    .map(({ path, label }, i) => ({
      label,
      kind: "file",
      hint: label === path || isRelative ? undefined : path,
      sort: String(i).padStart(5, "0"),
    }))
}
