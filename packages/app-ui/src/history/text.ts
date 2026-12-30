import type { Change, ChangeKind, Place, RestoreStep } from "@unitex/history"

import { baseName } from "../files/file-name.tsx"

const DAY = 24 * 60 * 60_000

/** By the calendar, so 0 is today. */
export function daysAgo(date: Date, now: Date): number {
  const midnight = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((midnight(now) - midnight(date)) / DAY)
}

const formatter = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat("en-GB", options)
  return (date: Date) => format.format(date)
}
const clock = formatter({ hour: "2-digit", minute: "2-digit" })
const weekday = formatter({ weekday: "short" })
const longWeekday = formatter({ weekday: "long" })
const shortDate = formatter({ day: "numeric", month: "short" })
const month = formatter({ month: "long" })

const isThisYear = (date: Date, now: Date) =>
  date.getFullYear() === now.getFullYear()

/** Such as "today", "Sun 27 Dec" or "27 Oct 2025". */
function day(date: Date, now: Date): string {
  const days = daysAgo(date, now)
  // A wrong clock can say that something was written tomorrow.
  if (days === 0) return "today"
  if (days === 1) return "yesterday"
  if (days < 60) return `${weekday(date)} ${shortDate(date)}`
  return isThisYear(date, now)
    ? shortDate(date)
    : `${shortDate(date)} ${date.getFullYear()}`
}
const when = (date: Date, now: Date) => `${day(date, now)}, ${clock(date)}`

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`
const list = (names: readonly string[]) =>
  new Intl.ListFormat("en-GB").format(names)

/** What happened, after the name of who did it, if that is known. */
const verb: Record<ChangeKind, string> = {
  added: "added this",
  removed: "deleted this",
  reworded: "reworded this",
  returned: "put this back",
  "moved-here": "moved this here",
  "moved-away": "moved this away",
  reflowed: "changed only the line breaks",
  "new-file": "added this file",
  "deleted-file": "deleted this file",
  renamed: "renamed this file",
  picture: "replaced this picture",
}

const revert: Record<ChangeKind, string> = {
  added: "Take out",
  removed: "Put back",
  reworded: "Use the old wording",
  returned: "Take out",
  "moved-here": "Move back",
  "moved-away": "Move back",
  reflowed: "Use the old breaks",
  "new-file": "Delete the file",
  "deleted-file": "Put back",
  renamed: "Use the old name",
  picture: "Use the old picture",
}

const reverted: Record<ChangeKind, string> = {
  added: "Taken out",
  removed: "Put back",
  reworded: "The old wording is back",
  returned: "Taken out",
  "moved-here": "Moved back",
  "moved-away": "Moved back",
  reflowed: "The old line breaks are back",
  "new-file": "The file is deleted",
  "deleted-file": "The file is back",
  renamed: "The old name is back",
  picture: "The old picture is back",
}

function placeName(place: Place): string {
  switch (place.type) {
    case "heading":
      return place.text
    case "file":
      return baseName(place.path)
    case "added":
      return `${baseName(place.path)} added`
    case "deleted":
      return `${baseName(place.path)} deleted`
    case "picture":
      return `New picture in ${baseName(place.path)}`
    case "renamed":
      return `${baseName(place.was)} renamed`
  }
}

/** Everything that the history shows, apart from what is in `english`. */
export const englishOfHistory = {
  // The frame
  backToEditor: "Back to editor",
  history: "History",
  nameVersion: "Name version",
  restoreProject: "Restore project…",
  more: "More",
  times: "Times",
  tools: "Comparison",
  source: "Source",
  both: "Both",
  pages: "Pages",
  changes: "Changes",
  show: "Show",
  chooseTime: "Choose a time",

  // When there is nothing to show
  loading: "Loading the history",
  comparing: "Comparing",
  failed: "The history could not be loaded",
  failedDetail: "Nothing is lost. Check your connection and try again.",
  offline: "The history needs a connection",
  changesOffline:
    "Offline. You can compare versions, but changes need a connection.",
  offlineDetail: "It opens as soon as there is one.",
  empty: "No history yet",
  emptyDetail:
    "From now on, everything that is written or deleted here can be found again. You don’t have to save anything.",
  noVersions: "No named versions yet",
  noVersionsDetail:
    "Whoever edits this project can name a version. You can then compare it here.",
  noChanges: "No changes",
  noChangesDetail: "The project is the same at both times.",

  // Times
  clock,
  day,
  when,
  month: (date: Date, now: Date, isStarted: boolean) =>
    (isStarted ? "Earlier in " : "") +
    month(date) +
    (isThisYear(date, now) ? "" : ` ${date.getFullYear()}`),
  dayGroup: (date: Date, now: Date) => {
    const days = daysAgo(date, now)
    if (days < 0) return `${weekday(date)} ${shortDate(date)}`
    if (days === 0) return `Today · ${shortDate(date)}`
    if (days === 1) return `Yesterday · ${shortDate(date)}`
    return `${weekday(date)} ${shortDate(date)} · ${days} days ago`
  },
  daysAgo: (date: Date, now: Date) => {
    const days = daysAgo(date, now)
    if (days <= 0) return capital(when(date, now))
    return days === 1 ? "Yesterday" : `${days} days ago`
  },
  now: "Now",
  beginning: "The beginning",
  yourLastVisit: "Your last visit",
  justBefore: "Just before",
  before: (moment: string) => `Before ${moment}`,
  from: "From",
  to: "To",
  /** Of a sitting. */
  fromTo: (start: Date, end: Date, now: Date) =>
    `${capital(when(start, now))} to ${clock(end)}`,
  startOfToday: "Start of today",
  aWeekAgo: "A week ago",
  anotherDay: "Another day…",
  goToDay: "Go to a day",
  capital,

  // The list
  sinceLastVisit: "Since your last visit",
  nobodyElse: "Nobody else",
  deletedText: "Deleted text",
  passages: (count: number) => plural(count, "passage"),
  namedVersions: "Named versions",
  versionActions: (name: string) => `Actions for ${name}`,
  noneFit: "Nothing was changed here.",
  sittingTitle: ({
    place,
    others,
    onlyDeleted,
  }: {
    place: Place
    others: number
    onlyDeleted: boolean
  }) =>
    (onlyDeleted && (place.type === "heading" || place.type === "file")
      ? `Text deleted in ${placeName(place)}`
      : placeName(place)) + (others > 0 ? ` and ${others} more` : ""),
  nothingLeft: "No changes left",
  completeSince: (date: Date, now: Date) =>
    `Complete since ${day(date, now)}. What was before that is only kept as it was in the named versions.`,

  // Searching
  searchHistory: "Search history",
  searchDeleted: "Search deleted text",
  filter: "Filter",
  allFiles: "All files",
  people: "People",
  everyone: "Everyone",
  you: "You",
  fileGone: "deleted",
  removeFilter: (name: string) => `Remove the filter ${name}`,
  addedText: "Added text",
  nothingFound: (query: string) => `Nothing was found for “${query}”.`,
  noDeletedFits: "No deleted text fits this.",
  noDeleted: "Nothing was deleted that is still missing.",
  backToTimes: "Back to all times",
  showMore: (count: number) => `Show ${count} more`,
  deletedAt: (at: Date, now: Date, isReplaced: boolean) =>
    `${isReplaced ? "Reworded" : "Deleted"} ${day(at, now)}`,
  addedAt: (at: Date, now: Date) => `Added ${day(at, now)}`,

  // One passage
  thisPassage: "This passage",
  changedTimes: (count: number) =>
    count === 0
      ? "never changed"
      : count === 1
        ? "changed once"
        : `changed ${count} times`,
  wroteThis: "wrote this",

  // People
  unknown: "Someone",
  youInText: "you",
  names: list,

  // The bar
  files: (count: number) => plural(count, "file"),
  countOf: (index: number, count: number) => `${index} of ${count}`,
  changeCount: (count: number) => plural(count, "change"),
  previousChange: "Previous change",
  nextChange: "Next change",
  showUnchanged: "Show unchanged text too",
  newFile: "new",

  // The source
  changesInSource: "Changes in the source",
  moreFor: (name: string) => `More for ${name}`,
  openInEditor: "Open in the editor",
  onlyThisFile: "Only times with this file",
  restoreFile: "Restore this file…",
  unchangedLines: (count: number) => plural(count, "unchanged line"),
  moreLines: (count: number) => plural(count, "more line"),
  moreDeleted: (count: number) =>
    `Show ${plural(count, "more deleted line", "more deleted lines")}`,
  pictureBefore: "Before",
  pictureNow: "Now",
  pictureAfter: "After",

  // The pages
  whichPages: "Pages of",
  buildingPages: (moment: string) => `Building the pages of “${moment}”`,
  pagesStage: {
    files: "Getting the files",
    queued: null,
    loading: "Loading the engine",
    running: null,
  },
  lastPages: "Until then you see the last ones.",
  noPagesYet: "No pages yet",
  noPagesYetDetail: "This is before the first file.",
  didNotBuild: (moment: string) => `“${moment}” does not build`,
  noMainThen: "The project had no main file.",
  noTargetThen: "Nothing said how to build the project.",
  /** One error in a line. */
  errorAt: (path: string | null, line: number | null, message: string) =>
    `${path ? `${path}${line === null ? "" : `, line ${line}`}: ` : ""}${message}`,
  moreErrors: (count: number) => `and ${plural(count, "more error")}`,
  searchingPages: "Looking for the nearest pages that build",
  stopSearching: "Stop",
  noneBuilds: "The times around it do not build either.",
  pagesInstead: (moment: string) => `These are the pages of “${moment}”`,
  pagesWithErrors: (count: number) =>
    count === 1
      ? "An error can keep something from showing"
      : `${count} errors can keep something from showing`,
  missingFiles: (paths: readonly string[]) =>
    paths.length === 1
      ? `${paths[0]} could not be loaded`
      : `${paths.length} files could not be loaded`,
  missingFilesDetail: "The pages can look different without it.",

  // A change
  /** `who` is null if there are no names. */
  sentence: (
    change: Pick<Change, "kind" | "was">,
    who: string | null,
    otherFile: string | null
  ) => {
    let what = verb[change.kind]
    if (change.kind === "moved-here" && otherFile) what += ` from ${otherFile}`
    if (change.kind === "moved-away" && otherFile)
      what = `moved this to ${otherFile}`
    if (change.kind === "renamed" && change.was) what += ` from ${change.was}`
    return capital(who ? `${who} ${what}` : what)
  },
  /** When it was worked on. */
  period: (start: Date, end: Date, now: Date) =>
    daysAgo(start, now) === daysAgo(end, now)
      ? when(end, now)
      : `${day(start, now)} to ${day(end, now)}`,
  goThere: "Go there",
  passageHistory: "History of this passage",
  revert,
  reverted: (kind: ChangeKind, isPast: boolean) =>
    `${reverted[kind]}${isPast ? " in today’s text" : ""}.`,
  nothingElse: "Nothing else changed.",
  undo: "Undo",
  undone: "Undone",
  nothingToUndo: "There is nothing to undo",
  compareWithNow: "Compare with now",
  whyNot: (
    kind: ChangeKind,
    reason: Exclude<Change["revert"], "possible">,
    isPresent: boolean
  ) => {
    if (reason === "file-gone") return "This file is gone now"
    if (reason === "changed-since") {
      // Nothing came later. It is only not clear what is whose.
      return isPresent ? "Mixed with other changes" : "Changed again since"
    }
    if (kind === "new-file") return "Deleted since"
    if (reason === "gone") return "Not in the text any more"
    return kind === "removed" ? "Back in the text already" : "Back already"
  },
  announce: (path: string, sentence: string, when: string) =>
    [`${baseName(path)}: ${sentence}`, when].filter(Boolean).join(", "),

  // Names of versions
  nameThisVersion: "Name this version",
  nameNow: "Keeps the text and the pictures as they are now.",
  nameThen: (moment: string) => `Names the project as it was ${moment}.`,
  everyoneSees: "Everyone in the project sees the name.",
  name: "Name",
  nameHint: "Such as “Sent to the editor”",
  nameMissing: "Enter a name.",
  nameTooLong: "This is too long.",
  renameVersion: "Rename this version",
  deleteVersion: (name: string) => `Delete “${name}”?`,
  deleteVersionDetail:
    "Only the name goes. What was written then stays in the history.",
  savedAs: (name: string) => `Saved as ${name}`,

  // Restoring
  restoreTo: (file: string | null, moment: string) =>
    `Restore ${file ?? "the project"} to “${moment}”`,
  restoreDetail: (moment: string | null, isForOthers: boolean) =>
    [
      moment && `As it was ${moment}.`,
      isForOthers && "For everyone in the project.",
      "Files that are not ticked stay as they are.",
    ]
      .filter(Boolean)
      .join(" "),
  nothingToRestore: "The project is the same now as it was then.",
  step: ({
    path,
    effect,
    willBe,
    picture,
    wordsBack,
    wordsGone,
  }: RestoreStep) => {
    if (effect === "goes-away") return "Goes away, it did not exist then"
    if (effect === "comes-back") return "Comes back"
    const words = [
      wordsBack > 0 &&
        `${plural(wordsBack, "word")} ${wordsBack === 1 ? "comes" : "come"} back`,
      wordsGone > 0 &&
        `${plural(wordsGone, "newer word")} ${wordsGone === 1 ? "goes" : "go"}`,
    ].filter(Boolean)
    const parts = [
      willBe && willBe !== path && `Called ${willBe} again`,
      picture && "The picture of that time",
      capital(words.join(", ")),
    ].filter(Boolean)
    return parts.length > 0 ? parts.join(". ") : "Only line breaks change"
  },
  wouldNotBuild: "The document would not build",
  missing: (by: string, path: string, now: string | null) =>
    `${by} asks for ${path}, which ${now ? `would be called ${now}` : "would not be there"}.`,
  isInTheWay: "Another file is in the way",
  /** `path` is where a file goes back to, and `other` is there now. */
  inTheWay: (path: string, other: string) =>
    path === other
      ? `There is another ${path} now, and only one can have this name.`
      : `${path} cannot be there together with ${other}.`,
  /** Such as the main file, which would go without another taking over. */
  hasToStay: (file: string | null) =>
    `Nothing was restored. The project needs ${file ?? "its main file"}, so it cannot go.`,
  /** Once the dialog that asked for it is closed. */
  notRestored: (why: string) => `Nothing was restored. ${why}`,
  writtenMeanwhile:
    "Nothing was restored, because someone wrote something just before.",
  leaveFiles: (names: readonly string[]) =>
    `Leave ${list(names)} as ${names.length === 1 ? "it is" : "they are"}`,
  restoreToo: (names: readonly string[]) => `Restore ${list(names)} too`,
  keptAsBefore:
    "The project as it is now is kept as the version “Before restoring”.",
  othersHere: (names: readonly string[]) =>
    `${list(names)} ${names.length === 1 ? "has" : "have"} the project open. If something changes before you confirm, you see it first.`,
  hasWritten: (who: string, file: string) =>
    `${who} has just written in ${file}`,
  fileChange: (
    kind: "renamed" | "deleted" | "replaced" | "removed" | "added",
    path: string,
    previous: string
  ) =>
    ({
      renamed: `Someone renamed ${previous} to ${path}`,
      deleted: `Someone deleted ${path}`,
      replaced: `Someone replaced ${path}`,
      removed: `Someone deleted text from ${path}`,
      added: `Someone added ${path}`,
    })[kind],
  quote: (text: string) => `“${text}”`,
  notRestoredYet: "Nothing is restored yet.",
  goesToo: "If you go on, this goes too.",
  staysThere: "That file stays as it is.",
  leaveFile: (file: string) => `Leave ${file} as it is`,
  restoreAll: "Restore project",
  restoreSome: (count: number) => `Restore ${plural(count, "file")}`,
  restoreAnyway: "Restore anyway",
  restoreFailed: "Nothing was restored. Check your connection and try again.",
  restored: (what: { file: string } | number | "all", moment: string) => {
    const subject =
      what === "all"
        ? "The project is"
        : typeof what === "number"
          ? `${what} files are`
          : `${what.file} is`
    return `${subject} as in “${moment}” again.`
  },

  // In the editor
  projectHistory: "Project history",
  nameThisVersionMenu: "Name this version…",
  historyKeys: /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⇧⌘H"
    : "Ctrl+Shift+H",
  changedSince: (names: readonly string[], since: Date, now: Date) => {
    const days = daysAgo(since, now)
    const time =
      days === 0
        ? clock(since)
        : days === 1
          ? "yesterday"
          : days > 0 && days < 7
            ? longWeekday(since)
            : day(since, now)
    return `${capital(list(names))} changed this since ${time}`
  },
  showChanges: "Show",
}
export type HistoryText = typeof englishOfHistory

/** Like `useText`. */
export const useHistoryText = (): HistoryText => englishOfHistory
