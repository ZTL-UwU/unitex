import type {
  BlobReference,
  FileId,
  HistoryPart,
  OperationProblem,
  Project,
  ProjectPath,
} from "@unitex/project-model"

/**
 * The state of the project after the update with this number. 0 is before the
 * history began. Only the ends of windows can be asked for, see `HistoryPart`.
 */
export type Moment = number

/** An account of the server. Null if nobody knows, as on this computer. */
export type Author = string | null

/** Work without a break of 30 minutes, by anyone. */
export interface Sitting {
  /** The moment before it. */
  from: Moment
  /** The moment after it, which also names the sitting. */
  to: Moment
  start: number
  end: number
  /** Whoever changed most first. */
  authors: Author[]
  /** In reading order. */
  files: FileId[]
  /**
   * Where most of it happened, and in how many other places. `onlyDeleted` if
   * nothing was written or added in any of them. Null if nothing is left of it.
   */
  title: { place: Place; others: number; onlyDeleted: boolean } | null
}

/** What names a sitting or stands above a change. */
export type Place =
  | { type: "heading"; text: string }
  | { type: "file"; path: ProjectPath }
  | { type: "added" | "deleted" | "picture"; path: ProjectPath }
  | { type: "renamed"; path: ProjectPath; was: ProjectPath }

/** A stretch of a line. `removed` text is not in the later state. */
export interface Piece {
  text: string
  state: "same" | "added" | "removed"
}

export interface DiffRow {
  /**
   * `mixed` lines have both added and removed text in them. `reflowed` ones
   * have the same words with other line breaks.
   */
  kind: "same" | "added" | "removed" | "mixed" | "reflowed"
  /** In the later state, from 1. Null for removed lines. */
  line: number | null
  /** In the earlier state, from 1. Null for added lines. */
  lineBefore: number | null
  /** Without the line break. */
  pieces: Piece[]
  /** The change that this line belongs to. */
  change: string | null
}

export type ChangeKind =
  | "added"
  | "removed"
  | "reworded"
  /** Text that was gone before and is back. */
  | "returned"
  | "moved-here"
  | "moved-away"
  | "reflowed"
  | "new-file"
  | "deleted-file"
  | "renamed"
  | "picture"

export interface Change {
  /**
   * Stays the same while the same two moments are compared, and also while the
   * later one is the present and people go on writing elsewhere. In text that
   * was put back or written anew, so that only its words are the same, they can
   * be matched in another way then.
   */
  id: string
  file: FileId
  kind: ChangeKind
  authors: Author[]
  /** When it was first and last worked on, between the two moments. */
  start: number
  end: number
  place: Place
  /** The text on one line, with gaps as `…`. Empty for whole files. */
  added: string
  removed: string
  /** The other end of a move. */
  twin: string | null
  /** For `renamed`. */
  was: ProjectPath | null
  /** Whether today's project can take it back, or why not. */
  revert:
    | "possible"
    /** It is already as before. */
    | "done"
    /** What came with it is gone, so there is nothing to take out. */
    | "gone"
    /** Someone wrote over it later. */
    | "changed-since"
    | "file-gone"
}

export interface FileComparison {
  id: FileId
  /** In the later state, or the last one it had. */
  path: ProjectPath
  /** If it had another path before. */
  was: ProjectPath | null
  status: "new" | "deleted" | "changed"
  /** All lines of a text file. Null for binary files. */
  rows: DiffRow[] | null
  /** Of a binary file, on both sides. Null where it did not exist. */
  before: BlobReference | null
  after: BlobReference | null
  changes: Change[]
}

export interface Comparison {
  from: Moment
  to: Moment
  /** Files with changes, in the order in which the document includes them. */
  files: FileComparison[]
}

/** Text that is nowhere in the project any more. */
export interface DeletedPassage {
  id: string
  file: FileId
  /** Of the file now, or the last one it had. */
  path: ProjectPath
  text: string
  /** The sitting in which it went. */
  sitting: Moment
  /** Its change when comparing the moment before that sitting with now. */
  change: string
  at: number
  author: Author
  wholeFile: boolean
  /** Other text took its place, so it was only reworded. */
  replaced: boolean
}

/** One state of a passage, newest first in a list. */
export interface Wording {
  /** The sitting that led to it. */
  sitting: Moment
  /** Its change when comparing the moments before and after that sitting. */
  change: string | null
  at: number
  authors: Author[]
  pieces: Piece[]
  /** Nobody had written any of it before. */
  isFirst: boolean
}

export interface SearchResult {
  deleted: DeletedPassage[]
  added: {
    sitting: Moment
    change: string
    at: number
    authors: Author[]
    file: FileId
    path: ProjectPath
    text: string
  }[]
  /** By their titles. */
  sittings: Moment[]
}

/** What going back to a moment does to one file. */
export interface RestoreStep {
  file: FileId
  path: ProjectPath
  effect: "comes-back" | "goes-away" | "changes"
  /** If its path changes. */
  willBe: ProjectPath | null
  /**
   * Files that are now where this one goes back to. `restore` refuses to bring
   * it back without them.
   */
  inTheWay: FileId[]
  /** Whether a binary file gets other content. */
  picture: boolean
  wordsBack: number
  wordsGone: number
}

/** A file that another one would ask for in vain after going back. */
export interface MissingFile {
  /** The file that includes it. */
  by: ProjectPath
  path: ProjectPath
  /** What the missing one is called now, if it is there. */
  now: ProjectPath | null
  /** Going back with these too would mend it. */
  fix: FileId[]
}

export type RevertResult =
  { ok: true } | { ok: false; reason: Exclude<Change["revert"], "possible"> }
/**
 * `inTheWay` is the file of today that the problem is about, if any. `no-main`:
 * that is the main file. It would go away, and no other one would take over.
 */
export type RestoreResult =
  | { ok: true }
  | {
      ok: false
      problem: OperationProblem | { type: "no-main" }
      inTheWay: FileId | null
    }

/** A file that exists or once did. */
export interface KnownFile {
  id: FileId
  /** Now, or the last one it had. */
  path: ProjectPath
  exists: boolean
}

/**
 * Everything the history knows. It changes nothing by itself: the methods that
 * bring something back make ordinary edits in the open `Project`, which come
 * back through `add` like the edits of others.
 */
export interface ProjectHistory {
  /** The present one. */
  readonly latest: Moment
  /** The first that can be shown. Before it nothing was kept. */
  readonly earliest: Moment

  /**
   * If the history was too large and its beginning was folded: the moment from
   * which on it is complete, and when that was.
   */
  readonly completeSince: { moment: Moment; at: number } | null

  /**
   * Adds later parts. A part whose numbers overlap known windows replaces them,
   * because the last window grows until the server closes it.
   */
  add(parts: readonly HistoryPart[]): void
  /** Oldest first. None if the parts do not say who and when. */
  sittings(): readonly Sitting[]
  compare(from: Moment, to: Moment): Comparison
  /** Newest first. */
  deletedPassages(): readonly DeletedPassage[]
  /** The wordings over time of the text that a change touched. */
  wordings(comparison: Comparison, change: string): Wording[]
  /** The same for the paragraph at a place in today's text. */
  wordingsAt(file: FileId, offset: number): Wording[]
  search(query: string): SearchResult
  /** In reading order, and then those that are gone. */
  files(): readonly KnownFile[]

  /**
   * The project of that time, such as for building its pages with
   * `takeSnapshot`. It is a copy. Whoever asked destroys its `doc`.
   */
  projectAt(moment: Moment): Project

  /**
   * Takes one change back, and its twin, wherever its text is now. It does all
   * of that and nothing else, or it changes nothing and says why.
   */
  revert(project: Project, comparison: Comparison, change: string): RevertResult

  restorePlan(moment: Moment): RestoreStep[]
  /** If only these files go back. */
  missingAfter(moment: Moment, files: ReadonlySet<FileId>): MissingFile[]
  /**
   * Makes these files as they were. With all of the plan, also the main file
   * and the target of that time. It does all of it or, if a file that stays as
   * it is would be in the way, nothing.
   */
  restore(
    project: Project,
    moment: Moment,
    files: ReadonlySet<FileId>
  ): RestoreResult
}
