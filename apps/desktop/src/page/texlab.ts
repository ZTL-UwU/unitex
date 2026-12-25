import type { LatexServer, ServerQuestion } from "@unitex/language-latex"

import type { ProjectKey } from "../project-key.ts"
import { maxTexlabText } from "../texlab.ts"
import { desktop } from "./desktop.ts"

/** TexLab in the main process, for one project. */
export function connectTexlab(project: ProjectKey): LatexServer {
  const about =
    <Answer>(
      ask: (
        question: ServerQuestion & { project: ProjectKey }
      ) => Promise<Answer | null>
    ) =>
    async (question: ServerQuestion) =>
      question.text.length <= maxTexlabText
        ? ask({ project, ...question })
        : null
  return {
    complete: about(desktop.completeLatex),
    explain: about(desktop.explainLatex),
    close: () => void desktop.closeLatex(project).catch(console.warn),
  }
}
