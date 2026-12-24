import { z } from "zod"

import type { Brand } from "./brand.ts"
import { utf8Length } from "./utf8.ts"

/**
 * A file's place in its project, such as `chapters/intro.tex`.
 *
 * Relative to the project root, with `/` between names, in Unicode NFC. Only
 * `parseProjectPath` makes one, so holding a `ProjectPath` means that its text
 * passed. It does not mean that writing to it is safe: a folder on disk can
 * still contain symbolic links.
 */
export type ProjectPath = Brand<string, "ProjectPath">

/** Why a path was refused. The first problem found, in this order. */
export type PathProblem =
  /** Nothing at all, or an empty name as in `a//b` and `a/`. */
  | "empty"
  /** Over 512 bytes, or a name over 255 bytes, in UTF-8. */
  | "too-long"
  /** `/etc/passwd` or `C:\file`. */
  | "absolute"
  /** A character that Windows, a terminal or a shell would misread. */
  | "character"
  /** `.` or `..` as a whole name. */
  | "dot-segment"
  /** Windows drops a dot or space at the end of a name. */
  | "trailing-dot-or-space"
  /** `NUL`, `aux.tex` and other Windows devices, and `.git`. */
  | "reserved-name"
  /** Compilers would read `-e.tex` as an option. */
  | "leading-dash"

export type PathResult =
  { ok: true; path: ProjectPath } | { ok: false; problem: PathProblem }

/**
 * - `\p{Cc}` and `\p{Cs}`: control characters and unpaired surrogates.
 * - Line separators and bidirectional controls, which disguise a name.
 * - `< > : " | ? * \`: not allowed on Windows.
 * - `` ` `` and `$`: a shell would misread them.
 */
const forbidden =
  /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069<>:"|?*\\`$]/u

/** Device names are reserved with any extension: `aux.tex` is a device too. */
const device = /^(con|prn|aux|nul|conin|conout|(com|lpt)[0-9¹²³]) *(\.|$)/i

/** Files in here can run commands when the user next runs Git in the folder. */
const git = /^(\.git|git~1)$/i

/**
 * Old macOS disks (HFS+) ignore these when comparing names, so `.g\u200cit` is
 * `.git` there. This is the list Git itself uses, without the characters that
 * `forbidden` refuses anyway. Elsewhere they are fine: Persian needs U+200C.
 */
const ignoredByHfs = /[\u200c-\u200f\u206a-\u206f\ufeff]/g

/**
 * The one check for project paths. Use it for paths from users, archives,
 * collaborators and other programs alike.
 *
 * It converts to NFC and otherwise only accepts or refuses. An importer that
 * reads Windows paths replaces `\` before calling it.
 */
export function parseProjectPath(input: string): PathResult {
  const refuse = (problem: PathProblem): PathResult => ({ ok: false, problem })

  if (input === "") return refuse("empty")
  if (input.length > 512) return refuse("too-long")

  // First, because NFC turns some characters into others: U+1FEF into "`".
  const path = input.normalize("NFC")
  if (/^([/\\]|[a-z]:)/i.test(path)) return refuse("absolute")
  if (forbidden.test(path)) return refuse("character")
  if (utf8Length(path) > 512) return refuse("too-long")

  for (const name of path.split("/")) {
    if (name === "") return refuse("empty")
    if (utf8Length(name) > 255) return refuse("too-long")
    if (name === "." || name === "..") return refuse("dot-segment")
    if (/[. ]$/.test(name)) return refuse("trailing-dot-or-space")
    if (device.test(name) || git.test(name.replace(ignoredByHfs, ""))) {
      return refuse("reserved-name")
    }
  }
  if (path.startsWith("-")) return refuse("leading-dash")

  return { ok: true, path: path as ProjectPath }
}

/** Like `parseProjectPath`, but throws. For paths written in our own code. */
export function projectPath(input: string): ProjectPath {
  const result = parseProjectPath(input)
  if (!result.ok) {
    throw new Error(
      `Invalid project path ${JSON.stringify(input)}: ${result.problem}`
    )
  }
  return result.path
}

export const projectPathSchema = z.string().transform((input, context) => {
  const result = parseProjectPath(input)
  if (result.ok) return result.path
  context.addIssue({
    code: "custom",
    message: `Invalid project path: ${result.problem}`,
  })
  return z.NEVER
})

/**
 * Two paths with equal keys are the same file on Windows and macOS, so one
 * project cannot hold both. Only for comparing: never show or store a key.
 */
export function pathClashKey(path: ProjectPath): string {
  return path.toUpperCase().toLowerCase().normalize("NFC")
}
