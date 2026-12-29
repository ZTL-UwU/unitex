import {
  foldParts,
  gatherParts,
  isTooLarge,
  type HistoryPart,
  type TimedUpdate,
} from "./history.ts"

/**
 * What the storage adapters of this computer share for recording a history.
 * They read and write rows, and everything about time and windows is here.
 *
 * An adapter has a merged state, the updates after it and the parts of the
 * history. Compacting moves updates into the parts and into the state.
 */
export interface UnrecordedContent {
  /** The merged state, if there are no parts that have what is in it. */
  base: { seq: number; update: Uint8Array } | null
  /**
   * The updates that are not in the parts, in order. Those without a time are
   * from before there was a history.
   */
  updates: readonly { seq: number; at: number | null; update: Uint8Array }[]
  /** When the base and the updates without a time last changed. */
  changedAt: number
}

/**
 * The parts of what is not recorded yet. What is from before the history
 * becomes one part with only what is still there. `stops` are the moments with
 * a name.
 *
 * - `last`: the part before, if it may go on. Then it comes back, with all that
 *   belongs to the same ten minutes.
 * - `after`: only what came after this moment, or whose window has it.
 */
export function recordParts(
  { base, updates, changedAt }: UnrecordedContent,
  stops: Iterable<number>,
  { last, after = 0 }: { last?: HistoryPart | undefined; after?: number } = {}
): {
  parts: HistoryPart[]
  /** The end of what is from before the history, or null. */
  recordedSince: number | null
} {
  const user = null
  const old: TimedUpdate[] = base ? [{ ...base, at: changedAt, user }] : []
  const timed: TimedUpdate[] = last
    ? [{ seq: last.seq, at: last.start, user, update: last.update }]
    : []
  for (const { seq, at, update } of updates) {
    if (at === null) old.push({ seq, at: changedAt, user, update })
    else if (seq > after) timed.push({ seq, at, user, update })
  }
  const recordedSince = old.at(-1)?.seq ?? null
  const before =
    recordedSince !== null && recordedSince > after
      ? foldParts(gatherParts(old), [recordedSince])
      : []
  const parts = gatherParts(timed, stops)
  if (last) {
    const { end } = parts[0]!
    parts[0] = { ...parts[0]!, first: last.first, end: Math.max(end, last.end) }
  }
  return { parts: [...before, ...parts], recordedSince }
}

/**
 * The moment that a name for `seq` belongs to: the end of its window, or the
 * last update before it. Null for `seq` is the present. Returns null if there
 * is nothing yet at that time.
 */
export function momentAt(
  seq: number | null,
  /** The last stored window that does not begin after `seq`. */
  stored: { first: number; seq: number } | undefined,
  { base, updates }: Pick<UnrecordedContent, "base" | "updates">
): number | null {
  const old = updates.filter(({ at }) => at === null).map(({ seq }) => seq)
  if (base) old.unshift(base.seq)
  const windows = [
    ...(stored ? [stored] : []),
    ...(old.length > 0 ? [{ first: old[0]!, seq: old.at(-1)! }] : []),
    ...updates.flatMap(({ seq, at }) =>
      at === null ? [] : [{ first: seq, seq }]
    ),
  ]
  return (
    windows.findLast(({ first }) => first <= (seq ?? Infinity))?.seq ?? null
  )
}

/**
 * Up to which moment to fold, or null if the history is not too large. That is
 * the oldest half of what was not folded yet. If named versions alone need
 * almost all of the space, it waits until there is enough to win.
 */
export function whereToFold(
  /** All of them. They can lack their content. */
  parts: readonly { seq: number; size: number }[],
  completeSince: number,
  limit: number,
  /** As in `isTooLarge`. */
  triedAt?: number
): number | null {
  const loose = parts.filter(({ seq }) => seq > completeSince)
  const sum = (some: readonly { size: number }[]) =>
    some.reduce((sum, { size }) => sum + size, 0)
  const size = sum(loose)
  if (!isTooLarge(sum(parts), triedAt, limit) || size < limit / 8) return null
  let rest = size
  for (const part of loose) {
    rest -= part.size
    if (rest <= size / 2) return part.seq
  }
  return null
}

/** How many bytes the updates of these parts have. */
export const sizeOfParts = (parts: readonly HistoryPart[]): number =>
  parts.reduce((sum, { update }) => sum + update.length, 0)

/**
 * For `foldPartsInTurns`: lets others work whenever it took more than a few
 * milliseconds.
 */
export function takingTurns(pause: () => Promise<void>): () => Promise<void> {
  let since = Date.now()
  return async () => {
    if (Math.abs(Date.now() - since) < 8) return
    await pause()
    since = Date.now()
  }
}
