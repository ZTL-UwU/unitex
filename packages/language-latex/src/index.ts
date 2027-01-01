/**
 * Completes, explains and formats LaTeX and BibTeX, from the texts of a project, what
 * its engine knows, and lists of our own. It knows no editor and no engine.
 */
import type { CommandInfo } from "@unitex/compiler-api"
import type {
  Completions,
  Explanation,
  LanguageService,
  TextPlace,
} from "@unitex/editor/services"

import { completeBibtex, explainBibtex } from "./bibtex.ts"
import { completeLatex, lineContext, type Knowledge } from "./complete.ts"
import { explainLatex } from "./explain.ts"
import { format } from "./format.ts"
import { isTex, ProjectIndex, type ProjectText } from "./project-index.ts"
import {
  askServer,
  explanationOf,
  hoverPatienceMs,
  listPatienceMs,
  type LatexServer,
  type ServerCompletions,
  type ServerQuestion,
} from "./server.ts"

export type { ProjectText } from "./project-index.ts"
export type * from "./server.ts"

export interface LatexProject {
  /** All files of the project, now. */
  files(): Iterable<ProjectText>
  /**
   * The commands of the engine, as of the last build. Without any, there are
   * those of our own lists and of the project.
   */
  engineCommands?(): readonly CommandInfo[]
  /** Adds to what our lists and the project say. */
  server?: LatexServer
}

export interface LatexLanguage {
  /** For the editor, one for `.tex` and one for `.bib` files. */
  services: LanguageService[]
  /**
   * Reads what is new in the project. Nobody has to call it, but whoever does
   * so in a quiet moment saves the next completion the work.
   */
  update(): void
  /**
   * The classes and packages that the texts load. While it stays the same, the
   * engine has nothing new to say.
   */
  requirement(): string
}

export function createLatexLanguage(project: LatexProject): LatexLanguage {
  const index = new ProjectIndex(() => project.files())
  const knowledge: Knowledge = {
    index,
    engineCommands: () => project.engineCommands?.() ?? [],
  }
  const { server } = project

  /** It was late, and still thinks about that list. */
  let isBehind = false
  async function listOfServer(question: ServerQuestion) {
    try {
      return await server!.complete(question)
    } finally {
      isBehind = false
    }
  }

  /** Our own answer, with what the server adds if it is quick. */
  async function complete(
    language: "latex" | "bibtex",
    at: TextPlace,
    signal: AbortSignal,
    answer: (more: ServerCompletions | null) => Completions | null
  ): Promise<Completions | null> {
    const own = answer(null)
    // Not for each word of prose.
    if (!server || !(own || (language === "latex" && lineContext(at)))) {
      return own
    }
    // The editor drops a list when someone types on before it is there. So a
    // slow server must not hold up each of them.
    const more = isBehind
      ? "late"
      : await askServer(listOfServer, language, at, index, listPatienceMs)
    if (more === "late") isBehind = true
    if (signal.aborted) return null
    // Then it can have its say at the next character.
    if (more === "late") return own && { ...own, isIncomplete: true }
    const all = more && answer(more)
    return all ? { ...all, isIncomplete: more.isIncomplete } : own
  }

  async function explain(
    language: "latex" | "bibtex",
    at: TextPlace,
    own: Explanation | null
  ): Promise<Explanation | null> {
    if (own || !server) return own
    const more = await askServer(
      server.explain,
      language,
      at,
      index,
      hoverPatienceMs
    )
    return more && more !== "late" ? explanationOf(more) : null
  }

  function* texts() {
    for (const { path, text } of project.files()) {
      if (isTex(path)) yield text() ?? ""
    }
  }

  return {
    services: [
      {
        language: "latex",
        triggers: "\\{[,(",
        complete: (at, signal) =>
          complete("latex", at, signal, (more) =>
            completeLatex(at, knowledge, more)
          ),
        explain: (at) => explain("latex", at, explainLatex(at, knowledge)),
        format: ({ text }) => format(text, [text, ...texts()]),
      },
      {
        language: "bibtex",
        triggers: "@{,",
        complete: (at, signal) =>
          complete("bibtex", at, signal, (more) =>
            completeBibtex(at, index, more)
          ),
        explain: (at) => explain("bibtex", at, explainBibtex(at)),
        format: ({ text }) => format(text, []),
      },
    ],
    update: () => index.update(),
    requirement: () =>
      [...index.classes(), ...index.packages()].sort().join(" "),
  }
}
