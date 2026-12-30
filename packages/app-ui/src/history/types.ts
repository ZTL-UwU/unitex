import type {
  Author,
  Change,
  Comparison,
  DeletedPassage,
  FileComparison,
  KnownFile,
  MissingFile,
  Moment,
  RestoreResult,
  RestoreStep,
  RevertResult,
  SearchResult,
  Sitting,
  Wording,
} from "@unitex/history"
import type { FileId, NamedVersion, ProjectPath } from "@unitex/project-model"
import type { CursorColor } from "@unitex/ui/lib/cursor-colors"
import type { ReactNode } from "react"

import type { Refusal } from "../dialogs/text-dialog.tsx"

/** Someone who wrote in the project or named a version. */
export interface HistoryPerson {
  id: string
  name: string
  color: CursorColor
}

/** What is compared. Without `to` it is the present, and moves on with it. */
export interface HistoryRange {
  from: Moment
  to: Moment | null
}

/**
 * What the history knows. The caller makes a new object each time something
 * changed. The functions are those of `ProjectHistory`, and are called while
 * drawing, so the same question has to give the same answer.
 */
export interface HistoryData {
  latest: Moment
  earliest: Moment
  completeSince: { moment: Moment; at: number } | null
  /** Oldest first. None for those who may only see named versions. */
  sittings: readonly Sitting[]
  versions: readonly NamedVersion[]
  deletedPassages: readonly DeletedPassage[]
  files: readonly KnownFile[]
  /** Everyone, also oneself. With fewer than two, no names are shown. */
  people: readonly HistoryPerson[]
  /** `changedBy` are the others who changed something since. */
  lastVisit: { seq: Moment; at: number; changedBy: readonly string[] } | null

  search(query: string): SearchResult
  wordings(comparison: Comparison, change: string): readonly Wording[]
  restorePlan(moment: Moment): readonly RestoreStep[]
  missingAfter(
    moment: Moment,
    files: ReadonlySet<FileId>
  ): readonly MissingFile[]
}

export type HistoryStatus =
  | { type: "loading" }
  /** It could not be loaded. */
  | { type: "failed"; onRetry: () => void }
  /** There is no connection, and it was not loaded before. */
  | { type: "offline" }
  | {
      type: "ready"
      history: HistoryData
      /** What people have chosen. See `startingRange` for the first one. */
      range: HistoryRange
      /**
       * The last comparison that is there, and what it is of. While that is not
       * `range`, it stays in view and nothing can be done with it.
       */
      shown: { range: HistoryRange; comparison: Comparison } | null
    }

/** What someone else wrote while the restore dialog was open. */
export interface WrittenMeanwhile {
  /** For a rename, text is the previous path. */
  kind?: "written" | "removed" | "deleted" | "renamed" | "replaced" | "added"
  author: Author
  file: FileId
  path: ProjectPath
  text: string
}

export interface RestoreRequest {
  moment: Moment
  files: ReadonlySet<FileId>
  /** What the person knows about when they confirm. */
  seen: readonly WrittenMeanwhile[]
}

export type RestoreAnswer =
  /** `before` is the version "Before restoring". */
  | { ok: true; before: Moment; undo: () => void }
  /** Someone wrote more than `seen`. The dialog stays open. */
  | { ok: false; reason: "written-meanwhile" }
  /** As in `RestoreResult`. */
  | ({ reason: "refused" } & Extract<RestoreResult, { ok: false }>)
  /** Such as without a connection. Nothing was changed. */
  | { ok: false; reason: "failed" }

/** Reverting is undone with the function that comes with it. */
export type RevertAnswer =
  { ok: true; undo: () => void } | Extract<RevertResult, { ok: false }>

/** A line of a file in the later one of the two states. */
export interface SourcePlace {
  file: FileId
  /** From 1. */
  line: number
}

/** For scrolling the source and the pages together. Stays the same object. */
export interface SourceLink {
  /**
   * Tells which line is at the top when someone scrolls the source themselves,
   * and not after `scrollTo`. Returns what ends it.
   */
  onScroll(listener: (place: SourcePlace) => void): () => void
  /** Brings a line to the top, or the nearest one that is in view. */
  scrollTo(place: SourcePlace): void
}

/** Which of the three is in view on wide screens. */
export type HistoryView = "source" | "both" | "pages"

export interface PersonOnPage {
  initials: string
  color: CursorColor
}

/** What the pages beside the source get. They fill their parent. */
export interface HistoryPagesProps {
  /** `both`: the source is beside it. `pages`: they have all the room. */
  view: "both" | "pages"
  /** Which state they show. Also changed with the B key. */
  side: "before" | "after"
  onSideChange: (side: "before" | "after") => void
  range: HistoryRange
  /** What is in view beside them. It belongs to `range`. */
  comparison: Comparison
  /** What people call a moment, such as "Now" or "yesterday, 10:10". */
  nameOf: (moment: Moment | null) => string
  /** For the margin. Nobody if there are no names to show. */
  peopleOf: (authors: readonly Author[]) => readonly PersonOnPage[]
  /** The chosen one, to mark it and to scroll there. */
  change: Change | null
  onChoose: (change: string) => void
  source: SourceLink
}

/** As `ColouredText` in the editor. */
export interface ColouredPiece {
  text: string
  color: string | null
  isBold: boolean
  isItalic: boolean
}

export interface HistoryScreenProps {
  projectName: string
  status: HistoryStatus
  /** Commenters and viewers only see named versions, and change nothing. */
  access: "edit" | "read"
  /** Null on this computer. */
  me: string | null
  /** IDs of the others who have the project open and may write. */
  othersHere?: readonly string[]
  present?: readonly HistoryPerson[]
  offline?: boolean
  onRangeChange: (range: HistoryRange) => void
  /** Back to the editor. */
  onClose: () => void
  /** Leaves the history. The line is there if today's text is shown. */
  onOpenFile: (file: FileId, line?: number) => void

  /** Null names the present one. The answer says why it was refused. */
  onNameVersion: (
    name: string,
    moment: Moment | null
  ) => Refusal | Promise<Refusal>
  onRenameVersion: (id: string, name: string) => Refusal | Promise<Refusal>
  onDeleteVersion: (id: string) => Refusal | Promise<Refusal>

  /** Makes an edit in today's project. */
  onRevert: (comparison: Comparison, change: string) => RevertAnswer
  onRestore: (request: RestoreRequest) => RestoreAnswer | Promise<RestoreAnswer>
  /**
   * Called with true when the restore dialog opens, and with false when it
   * closes. It can close while `onRestore` has not answered yet.
   */
  onRestoreDialog?: (isOpen: boolean) => void
  /** What others wrote since the restore dialog opened, oldest first. */
  meanwhile?: readonly WrittenMeanwhile[]

  /**
   * The colours of the lines of a file. Without it, or if it gives null or
   * fails, the text is plain.
   */
  colourLines?: (
    path: ProjectPath,
    lines: readonly string[]
  ) => Promise<readonly (readonly ColouredPiece[])[] | null>
  /** The content of a binary file in one of the two states. */
  renderPicture: (file: FileComparison, side: "before" | "after") => ReactNode
  /** What was in view last time. Otherwise it is both. */
  defaultView?: HistoryView
  onViewChange?: (view: HistoryView) => void
  /** Without it there is only the source, and nothing to switch. */
  renderPages?: (props: HistoryPagesProps) => ReactNode
}
