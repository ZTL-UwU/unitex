import { storageProblemOf } from "./storage-problem.ts"
import type { Text } from "./text.ts"

/** Why something was not stored, from the error that the storage gave. */
export function whyNotStored(error: unknown, text: Text): string {
  const problem = storageProblemOf(error)
  if (problem === "full") return text.notStoredFull
  if (problem === "limit") return text.notStoredLimit
  if (problem === "newer" || problem === "damaged") {
    return `${text.storageProblem[problem].title}.`
  }
  return text.notStored
}
