/**
 * Why the storage with the projects did not do something:
 *
 * - `newer`: a newer version of the app wrote it.
 * - `limit`: it is more than the app takes at once.
 */
export type StorageProblem = "newer" | "damaged" | "full" | "limit" | "failed"

const known: readonly string[] = ["newer", "damaged", "limit"]

/** From the error that the storage gave. Those of the desktop app say why. */
export function storageProblemOf(error: unknown): StorageProblem {
  if (!(error instanceof Error)) return "failed"
  if (error.name === "QuotaExceededError") return "full"
  return error.name === "StorageError" && known.includes(error.message)
    ? (error.message as StorageProblem)
    : "failed"
}
