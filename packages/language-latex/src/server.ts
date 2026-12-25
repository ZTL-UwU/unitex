import type { Explanation, TextPlace } from "@unitex/editor/services"

import type { ProjectIndex } from "./project-index.ts"
import { escapeMarkdown } from "./plain-text.ts"

/**
 * A language server that knows more than our lists, such as TexLab. It gets one
 * text and never fails: without an answer, there is null.
 */
export interface LatexServer {
  complete(question: ServerQuestion): Promise<ServerCompletions | null>
  explain(question: ServerQuestion): Promise<ServerExplanation | null>
  /** The project is closed. */
  close(): void
}

/** Lines and characters count from 0, in UTF-16 units. */
export interface ServerQuestion {
  language: "latex" | "bibtex"
  text: string
  line: number
  character: number
}

export interface ServerCompletions {
  /** It has more that fit. */
  isIncomplete: boolean
  /** What the items replace, in the same line. */
  from: number
  to: number
  items: {
    /** Without a backslash. */
    label: string
    /** Such as `amsmath.sty`, `α, built-in` or `user-defined`. */
    detail?: string
    /** Plain text. */
    about?: string
  }[]
}

export interface ServerExplanation {
  /** What it is about, in the same line. */
  from: number
  to: number
  /** Plain text. */
  text: string
}

/** The name of the package or class in `detail`. */
export const fileOf = (detail = ""): string | undefined =>
  /([\w-]+)\.(?:sty|cls)\b/.exec(detail)?.[1]

export const symbolOf = (detail = ""): string | undefined =>
  /^(\S{1,4}), /u.exec(detail)?.[1]

/** A good list now is worth more than a better one later. */
export const listPatienceMs = 50
/** Nobody sees that they wait for it. */
export const hoverPatienceMs = 200

/**
 * Asks about a place, and gives `late` if that takes too long. The server sees
 * no other file. So a first line, which it does not know is ours, loads the
 * packages of the whole project.
 */
export async function askServer<Answer extends { from: number; to: number }>(
  ask: (question: ServerQuestion) => Promise<Answer | null>,
  language: ServerQuestion["language"],
  { line, column, text }: TextPlace,
  index: ProjectIndex,
  patienceMs: number
): Promise<Answer | "late" | null> {
  const load = (command: string, names: Iterable<string>) =>
    `\\${command}{${[...names].filter((name) => /^[\w-]+$/.test(name)).join()}}`
  const loaded =
    language === "latex"
      ? load("documentclass", index.classes()) +
        load("usepackage", index.packages())
      : ""
  const answer = ask({
    language,
    // TexLab finds nothing at the very end.
    text: `${loaded}\n${text()}\n`,
    line,
    character: column - 1,
  }).catch((error: unknown) => {
    console.warn("The language server failed:", error)
    return null
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), patienceMs)
  })
  try {
    return await Promise.race([answer, late])
  } finally {
    clearTimeout(timer)
  }
}

export const explanationOf = ({
  text,
  from,
  to,
}: ServerExplanation): Explanation => ({
  blocks: [escapeMarkdown(text.replaceAll("`", ""))],
  from: from + 1,
  to: to + 1,
})
