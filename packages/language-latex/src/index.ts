/**
 * Completes and explains LaTeX and BibTeX, from the texts of a project, what
 * its engine knows, and lists of our own. It knows no editor and no engine.
 */
import type { CommandInfo } from "@unitex/compiler-api"
import type { LanguageService } from "@unitex/editor/services"

import { completeBibtex, explainBibtex } from "./bibtex.ts"
import { completeLatex, type Knowledge } from "./complete.ts"
import { explainLatex } from "./explain.ts"
import { ProjectIndex, type ProjectText } from "./project-index.ts"

export type { ProjectText } from "./project-index.ts"

export interface LatexProject {
  /** All files of the project, now. */
  files(): Iterable<ProjectText>
  /**
   * The commands of the engine, as of the last build. Without any, there are
   * those of our own lists and of the project.
   */
  engineCommands?(): readonly CommandInfo[]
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
  return {
    services: [
      {
        language: "latex",
        triggers: "\\{[,(",
        complete: async (at) => completeLatex(at, knowledge),
        explain: async (at) => explainLatex(at, knowledge),
      },
      {
        language: "bibtex",
        triggers: "@{,",
        complete: async (at) => completeBibtex(at, index),
        explain: async (at) => explainBibtex(at),
      },
    ],
    update: () => index.update(),
    requirement: () =>
      [...index.classes(), ...index.packages()].sort().join(" "),
  }
}
