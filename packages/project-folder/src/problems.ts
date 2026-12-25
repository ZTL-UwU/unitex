import { BlockedError, SwappedError } from "./place.ts"

/** Why something on the disk did not work. */
export type DiskProblem =
  | "missing"
  | "not-a-folder"
  | "not-allowed"
  | "read-only"
  | "full"
  /** Another program has it open, and the system does not allow both. */
  | "in-use"
  | "name-too-long"
  /** Someone exchanged a file or folder meanwhile. Writing again can work. */
  | "swapped"
  /** Everything else, such as a damaged or unplugged disk. */
  | "disk"

const problems: Record<string, DiskProblem> = {
  ENOENT: "missing",
  ENOTDIR: "not-a-folder",
  ELOOP: "not-a-folder",
  EACCES: "not-allowed",
  EPERM: "not-allowed",
  EROFS: "read-only",
  ENOSPC: "full",
  EDQUOT: "full",
  EBUSY: "in-use",
  ETXTBSY: "in-use",
  ENAMETOOLONG: "name-too-long",
}

export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" ? code : ""
}

/** Throws mistakes in our own code again. */
export function diskProblem(error: unknown): DiskProblem {
  if (error instanceof SwappedError) return "swapped"
  if (error instanceof BlockedError) return "not-a-folder"
  const code = codeOf(error)
  // System errors have codes like these, Node's own ones start with ERR_.
  if (!/^E(?!RR_)[A-Z0-9]+$|^UNKNOWN$/.test(code)) throw error
  return problems[code] ?? "disk"
}

export const isRecordsError = (error: unknown) =>
  codeOf(error) === "ERR_SQLITE_ERROR"
