/** What the desktop app knows of the computer that it runs on. */
export type System = "linux" | "macos" | "windows"

export interface ComputerCompiler {
  id: string
  name: string
  language: "latex" | "typst"
  /** Null while it is being asked. */
  state:
    | null
    | { is: "found"; version: string | null }
    | { is: "missing"; programs: readonly string[] }
    /** `detail` is what it said. */
    | { is: "broken"; detail: string }
}

/** Why a project cannot be written to its folder, or a file in it. */
export type FolderProblem =
  | "missing"
  /** It was deleted, or it is not the one that the project was written to. */
  | "other-folder"
  | "not-a-folder"
  | "not-allowed"
  | "read-only"
  | "full"
  | "in-use"
  | "name-too-long"
  | "swapped"
  | "disk"
  | "unsuitable"
  | "taken"
  | "busy"
  | "records"
  | "records-damaged"
  | "closed"

/** A file in the folder that is not as the app left it. */
export interface OutsideChange {
  path: string
  /** `foreign`: it was never the app's. `blocked`: it cannot be read at all. */
  kind: "changed" | "deleted" | "foreign" | "blocked"
  /** The project does not have the file any more. */
  deleting: boolean
}

/** Why the project did not take the version of the folder. */
export type WhyNotTaken =
  "not-text" | "too-large" | "changed" | "not-stored" | "read-only" | "failed"

export type SkippedReason = "acts-by-itself" | "misread-name" | "clash"

/** TexLab, which adds to the suggestions for LaTeX. */
export interface TexlabState {
  /** `unsupported`: there is none, and none to download. */
  is: "downloaded" | "installed" | "missing" | "unsupported"
  /** Why it did not work, if it did not. */
  download: null | "running" | "offline" | "damaged" | "failed"
}

/** Whether the person wants the download. `hidden`: there is none. */
export type TexyonState = "hidden" | "open" | "refused" | "agreed"

/** Why the app does not add a server. */
export type ServerNotAdded =
  | "address"
  /** Plain HTTP, and not this computer. */
  | "insecure"
  | "unreachable"
  | "certificate"
  | "moved"
  | "not-unitex"
  | "app-outdated"
  | "server-outdated"
  | "too-many"
  /** It could not be stored. */
  | "failed"
