import type { OperationProblem } from "@unitex/project-model"

import type { Text } from "./text.ts"

/** Why a file could not be added, renamed or moved, in plain words. */
export function describeProblem(problem: OperationProblem, text: Text): string {
  switch (problem.type) {
    case "path":
      return text.pathProblem(problem.problem)
    case "clash":
      return problem.existing.toLowerCase() === problem.path.toLowerCase()
        ? text.pathTaken(problem.existing)
        : text.pathBlocked(problem.existing)
    case "not-found":
      return text.fileGone
    case "into-itself":
      return text.intoItself
    case "wrong-kind":
    case "document":
      return text.cannotChange
  }
}
