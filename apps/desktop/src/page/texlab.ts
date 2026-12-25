import type { LatexServer, ServerQuestion } from "@unitex/language-latex"
import type { ProjectId } from "@unitex/project-model"

import { maxTexlabText } from "../texlab.ts"
import { desktop } from "./desktop.ts"

/** TexLab in the main process, for one project. */
export function connectTexlab(project: ProjectId): LatexServer {
  const about =
    <Answer>(
      ask: (
        question: ServerQuestion & { project: ProjectId }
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
