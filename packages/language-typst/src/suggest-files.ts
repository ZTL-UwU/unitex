/**
 * Completes file names and fonts. Tinymist only knows the files that are open
 * in it, and no fonts, as it has none in a browser.
 */
import type {
  Completion,
  CompletionKind,
  Completions,
} from "@unitex/editor/services"
import type { Project, ProjectPath } from "@unitex/project-model"

import { filesFor } from "./file-kinds.ts"

type Line = { path: ProjectPath; column: number; lineText: string }

export interface OwnCompletions extends Completions {
  /** Between quotes, where nothing else can go. */
  inside: boolean
}

const list = String.raw`(?:\(\s*(?:"[^"]*"\s*,\s*)*)?`

/** The first argument, or one in a list there, with or without its quote. */
const inPath = new RegExp(
  // In prose, someone can "import" something else.
  String.raw`(?:(?:^|[#{;])\s*(import|include)\s+(?=")` +
    `|(?:^|[^\\p{L}\\p{N}_-])(${Object.keys(filesFor).join("|")})` +
    String.raw`\s*\(\s*${list})(?:"([^"]*))?$`,
  "u"
)

/** Null if the caret is not where a file goes. */
export function suggestPaths(
  { path, column, lineText }: Line,
  project: Project
): OwnCompletions | null {
  const before = lineText.slice(0, column - 1)
  const [, keyword, called, typed] = inPath.exec(before) ?? []
  const fits = filesFor[keyword ?? called ?? ""]
  // A package, which is no file.
  if (!fits || typed?.startsWith("@")) return null
  const names = project.view.files.flatMap((file) => {
    if (file.path === path || !fits(file.path)) return []
    return typed?.startsWith("/")
      ? `/${file.path}`
      : relativePath(path, file.path)
  })
  return inQuotes(names, "file", typed, lineText, column)
}

const inFont = new RegExp(
  String.raw`(?:^|[(,])\s*font:\s*${list}(?:"([^"]*))?$`
)

export const isInFont = ({ column, lineText }: Line): boolean =>
  inFont.test(lineText.slice(0, column - 1))

/** Null if the caret is not where a font goes. */
export function suggestFonts(
  { column, lineText }: Line,
  families: readonly string[]
): OwnCompletions | null {
  const match = inFont.exec(lineText.slice(0, column - 1))
  return match && inQuotes(families, "constant", match[1], lineText, column)
}

/** `typed` is what follows the opening quote, if that is there already. */
function inQuotes(
  names: readonly string[],
  kind: CompletionKind,
  typed: string | undefined,
  lineText: string,
  column: number
): OwnCompletions {
  const inside = typed !== undefined
  // All between the quotes, if there is a second one.
  const rest =
    (inside && /^[^"]*(?=")/.exec(lineText.slice(column - 1))?.[0]) || ""
  return {
    inside,
    from: column - (typed?.length ?? 0),
    to: column + rest.length,
    items: names.map((label): Completion => {
      const text = label.replace(/[\\"]/g, "\\$&")
      // Before what Tinymist lists, which starts with a digit.
      const sort = `!${label}`
      return { label, kind, insert: inside ? text : `"${text}"`, sort }
    }),
  }
}

function relativePath(from: ProjectPath, to: ProjectPath): string {
  const start = from.split("/").slice(0, -1)
  const end = to.split("/")
  let same = 0
  while (same < start.length && start[same] === end[same]) same++
  return [...start.slice(same).map(() => ".."), ...end.slice(same)].join("/")
}
