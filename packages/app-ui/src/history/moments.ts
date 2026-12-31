import type { Author, Moment, Sitting } from "@unitex/history"

import type { HistoryData, HistoryPerson, HistoryRange } from "./types.ts"
import { daysAgo, type HistoryText } from "./text.ts"

/** Sittings are listed by day for this many days, and by month before that. */
const RECENT_DAYS = 14

export const sameRange = (a: HistoryRange, b: HistoryRange) =>
  a.from === b.from && a.to === b.to

/** Whether anything was written since the last visit. */
export const isNewSinceVisit = ({
  sittings,
  lastVisit,
}: Pick<HistoryData, "sittings" | "lastVisit">) =>
  lastVisit !== null && sittings.some(({ to }) => to > lastVisit.seq)

/** What the history opens with, or null if there is nothing to compare. */
export function startingRange(
  history: Pick<HistoryData, "sittings" | "versions" | "lastVisit">,
  access: "edit" | "read"
): HistoryRange | null {
  if (access === "read") {
    const version = newestVersion(history.versions)
    return version ? { from: version.seq, to: null } : null
  }
  if (isNewSinceVisit(history))
    return { from: history.lastVisit!.seq, to: null }
  const sitting = history.sittings.at(-1)
  return sitting ? { from: sitting.from, to: null } : null
}

/**
 * Whether people with this role may see it. Those who only read see named
 * versions, and can have lost their role while the history was open.
 */
export function isAllowed(
  { from, to }: HistoryRange,
  versions: HistoryData["versions"],
  access: "edit" | "read"
) {
  const isNamed = (moment: Moment) => versions.some(({ seq }) => seq === moment)
  return access === "edit" || (isNamed(from) && (to === null || isNamed(to)))
}

/** What the history has for people who only read, whatever else it knows. */
export const onlyVersions = (history: HistoryData): HistoryData => ({
  ...history,
  sittings: [],
  people: [],
  lastVisit: null,
})

const newestVersion = (versions: HistoryData["versions"]) =>
  versions.reduce<HistoryData["versions"][number] | null>(
    (best, version) => (!best || version.seq >= best.seq ? version : best),
    null
  )

/** The last sitting goes on, so its end is the present. */
export const rangeOf = (
  sitting: Pick<Sitting, "from" | "to">,
  latest: Moment
): HistoryRange => ({
  from: sitting.from,
  to: sitting.to >= latest ? null : sitting.to,
})

/** In the right order. The same moment twice is that moment and now. */
export function orderedRange(
  from: Moment,
  to: Moment | null,
  latest: Moment
): HistoryRange {
  if (to === null || to >= latest) return { from, to: null }
  if (to === from) return { from, to: null }
  return to < from
    ? { from: to, to: from >= latest ? null : from }
    : { from, to }
}

/** Moments, by time and by name. */
export function makeTimeline(
  history: HistoryData,
  text: HistoryText,
  now: Date
) {
  const { sittings, versions, latest, earliest, lastVisit } = history

  const sittingAt = (moment: Moment) =>
    sittings.find(({ from, to }) => from < moment && moment <= to)
  const versionAt = (moment: Moment) =>
    versions.findLast(({ seq }) => seq === moment)

  /** When it was, or null if nobody knows. */
  const timeOf = (moment: Moment): number | null => {
    const sitting = sittingAt(moment)
    const version = versionAt(moment)
    if (version) {
      // It can have got its name much later, when more was written already.
      const next = sittings.find(({ from }) => from >= moment)
      const wasPresent = !next || next.start > version.createdAt
      return wasPresent || !sitting ? version.createdAt : sitting.end
    }
    if (sitting?.to === moment) return sitting.end
    if (lastVisit?.seq === moment) return lastVisit.at
    return sitting?.start ?? null
  }

  /** The state in which the project was at a time. */
  const before = (time: number): Moment =>
    sittings.findLast(({ end }) => end < time)?.to ?? earliest

  const isPresent = (moment: Moment | null) =>
    moment === null || moment === latest

  const whenWas = (moment: Moment): string | null => {
    const time = timeOf(moment)
    return time === null ? null : text.when(new Date(time), now)
  }

  /** Such as "Now", "Submitted" or "yesterday, 10:10". */
  const nameOf = (moment: Moment | null): string => {
    if (moment === null || isPresent(moment)) return text.now
    const version = versionAt(moment)
    if (version) return version.name
    if (lastVisit?.seq === moment) return text.yourLastVisit
    if (moment <= earliest) return text.beginning
    return text.capital(whenWas(moment) ?? text.beginning)
  }

  /** If exactly one sitting is shown. */
  const onlySitting = ({ from, to }: HistoryRange): Sitting | null =>
    sittings.find(
      (sitting) => sitting.from === from && sitting.to === (to ?? latest)
    ) ?? null

  return { sittingAt, versionAt, timeOf, before, whenWas, nameOf, onlySitting }
}
export type Timeline = ReturnType<typeof makeTimeline>

export interface SittingGroup {
  type: "day" | "month"
  key: string
  date: Date
  /** Newest first. */
  sittings: Sitting[]
}

/** Newest first. */
export function groupSittings(
  sittings: readonly Sitting[],
  now: Date
): SittingGroup[] {
  const groups: SittingGroup[] = []
  for (const sitting of sittings.toReversed()) {
    const date = new Date(sitting.start)
    const type = daysAgo(date, now) <= RECENT_DAYS ? "day" : "month"
    const key = monthKey(date) + (type === "day" ? `-${date.getDate()}` : "")
    const last = groups.at(-1)
    if (last?.key === key) last.sittings.push(sitting)
    else groups.push({ type, key, date, sittings: [sitting] })
  }
  return groups
}
export const monthKey = (date: Date) =>
  `${date.getFullYear()}-${date.getMonth() + 1}`

const first = (name: string) => name.trim().split(/\s+/)[0]!
/** First names, or whole ones where two people have the same. */
export function shortNames(people: readonly Pick<HistoryPerson, "name">[]) {
  const count = new Map<string, number>()
  for (const { name } of people)
    count.set(first(name), (count.get(first(name)) ?? 0) + 1)
  return ({ name }: Pick<HistoryPerson, "name">) =>
    count.get(first(name)) === 1 ? first(name) : name.trim()
}

/** Who the authors are, in words. */
export function makeNames(
  people: readonly HistoryPerson[],
  me: string | null,
  text: HistoryText
) {
  const byId = new Map(people.map((person) => [person.id, person]))
  const short = shortNames(people)
  /** Each only once. */
  const known = (authors: readonly Author[]) =>
    [...new Set(authors)].flatMap((id) => (id !== null && byId.get(id)) || [])

  const names = (authors: readonly Author[], isWhole = false): string[] => {
    const persons = known(authors)
    const others = persons.filter(({ id }) => id !== me)
    return [
      ...others.map((person) => (isWhole ? person.name : short(person))),
      ...(persons.length < new Set(authors).size ? [text.unknown] : []),
      ...(persons.length > others.length ? [text.youInText] : []),
    ]
  }
  return {
    /** Nobody asks for a name if only one person ever wrote. */
    isShown: people.length > 1,
    /** False on this computer alone, and for those who may not see it. */
    hasPeople: people.length > 0,
    people: known,
    /** One name whole, and several short, oneself last. */
    say: (authors: readonly Author[]) =>
      text.names(names(authors, new Set(authors).size === 1)),
    sayShort: (authors: readonly Author[]) => text.names(names(authors)),
    names,
  }
}
export type Names = ReturnType<typeof makeNames>
