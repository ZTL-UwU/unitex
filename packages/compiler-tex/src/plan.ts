import { sameInput } from "./comparison.ts"
import type { IndexedPage } from "./live-stop.ts"
import type { CheckpointRunner, LineRange, StepOutcome } from "./runner.ts"
import type { CheckpointId, SourceVersion } from "./types.ts"

/**
 * The one place that decides where a run begins after a change, which checkpoints
 * it saves, and when it may stop. A run starts at the last checkpoint that
 * has read nothing that changed. Only a complete run can settle the document.
 */

type Sources = ReadonlyMap<string, SourceVersion>

/**
 * The last checkpoint whose past is the same with these files. What a checkpoint
 * has read only grows along the timeline, so half of them need no look. Null if
 * there is none, and a new engine has to begin. `fits` has to be the same for all
 * from some place on.
 */
export function startOf(
  runner: CheckpointRunner,
  sources: Sources,
  fits: (id: CheckpointId) => boolean = () => true
): CheckpointId | null {
  const ids = runner
    .getTimeline()
    .map(({ id }) => id)
    .filter((id) => runner.info(id))
  let [good, bad] = [-1, ids.length]
  while (bad - good > 1) {
    const middle = (good + bad) >> 1
    const id = ids[middle]!
    if (runner.canStartFrom(id, sources) && fits(id)) good = middle
    else bad = middle
  }
  return ids[good] ?? null
}

/**
 * Whether a run makes no PDF. It takes a third less for a book with large images.
 * Pages that need the PDF are shown when the document is settled, so the first run
 * never has to make it.
 */
export const isDraft = (isFirst: boolean, needsPdf: boolean) =>
  isFirst || !needsPdf

/** Whether the run has done all that is needed. */
export const isOver = ({ result }: StepOutcome) => result.reason === "end"

/**
 * Whether to save a checkpoint after this page. `isFirst`: the run has no
 * auxiliary files yet, so another one follows from the start of the document.
 * Only an edit during this run can use its checkpoints.
 */
export function savesPage(page: number, isFirst: boolean, focus = 0): boolean {
  if (isFirst) return page % 8 === 0
  return page <= 24 || page % 2 === 0 || Math.abs(page - focus) <= 2
}

export interface Edit {
  path: string
  first: number
  oldEnd: number
  end: number
}

/** The changed lines of each file, including any intervening unchanged text.
 * Byte inputs and changes to the set of files need a complete replay. */
export function editsBetween(before: Sources, after: Sources): Edit[] | null {
  if (before.size !== after.size) return null
  const edits: Edit[] = []
  for (const [path, old] of before) {
    const next = after.get(path)
    if (old === next) continue
    if (!next) return null
    const a = old.bytes,
      b = next.bytes
    let i = 0
    while (i < a.length && a[i] === b[i]) i++
    if (i === a.length && i === b.length) continue
    if (old.byteInput || next.byteInput) return null
    let j = a.length,
      k = b.length
    while (j > i && k > i && a[j - 1] === b[k - 1]) {
      j--
      k--
    }
    const line = (v: SourceVersion, pos: number) => {
      let n = 1
      while (n < v.starts.length && v.starts[n]! <= pos) n++
      return n
    }
    edits.push({
      path,
      first: line(next, i),
      oldEnd: line(old, j),
      end: line(next, k),
    })
  }
  return edits
}

interface ComparablePage extends IndexedPage {
  readonly lines: ReadonlyMap<string, LineRange>
  readonly lua: string | undefined
}

/** First page in the old run that had read every edited region. */
export function firstEligible(
  entries: readonly ComparablePage[],
  edits: Edit[]
) {
  let first = 0
  for (const { path, oldEnd } of edits) {
    const at = entries.findIndex(
      (p) => (p.lines.get(path)?.maxLine ?? 0) >= oldEnd
    )
    if (at < 0) return Infinity
    first = Math.max(first, at + 1)
  }
  return first
}

/** A candidate needs the same unread input and the same boundary. The
 * index must still prove that no later read can observe a difference. */
export function candidate(
  entries: readonly ComparablePage[],
  from: number,
  current: ComparablePage
) {
  let blocker = "input"
  for (let i = from; i < entries.length - 1; i++) {
    const old = entries[i]!
    if (!sameInput(old.openStack, current.openStack)) continue
    if (!current.lua || old.lua !== current.lua) {
      blocker = "Lua"
      continue
    }
    blocker = "boundary"
    const a = old.record.boundary,
      b = current.record.boundary
    if (a && b && a.lo === b.lo && a.hi === b.hi) return { onto: i + 1 }
  }
  return { blocker }
}
