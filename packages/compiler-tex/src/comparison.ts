import type {
  HostSavedState,
  PageEvent,
  RecordEvent,
  SourceVersion,
  StateKey,
  WriteEvent,
} from "./types.ts"

export type InputPosition = readonly [
  path: string,
  line: number,
  remaining: number,
  file?: SourceVersion,
]

export function inputStackOf(host: HostSavedState): InputPosition[] {
  const stack: InputPosition[] = []
  for (const s of host.streams)
    if (s?.file && s.line !== undefined)
      stack.push([s.path, s.line, s.file.starts.length - s.line, s.file])
  return stack
}

// Versions are immutable. Compare their bytes backwards once, even if
// every page of a shifted document reaches a candidate and rejects it.
const common = new WeakMap<SourceVersion, WeakMap<SourceVersion, number>>()
function sharedBytes(a: SourceVersion, b: SourceVersion) {
  let matches = common.get(a)
  if (!matches) common.set(a, (matches = new WeakMap()))
  let count = matches.get(b)
  if (count === undefined) {
    count = 0
    const x = a.bytes,
      y = b.bytes
    while (
      count < x.length &&
      count < y.length &&
      x[x.length - count - 1] === y[y.length - count - 1]
    )
      count++
    matches.set(b, count)
  }
  return count
}

/** A shift in the prefix is harmless here. Reads of line numbers are
 * separate dependencies. The suspended streams must have identical tails. */
export function sameInput(
  left: readonly InputPosition[],
  right: readonly InputPosition[]
) {
  return (
    left.length === right.length &&
    left.every(([path, line, remaining, file], index) => {
      const [name, at, count, next] = right[index]!
      if (path !== name || remaining !== count || !file || !next) return false
      if (file === next) return true
      const a = file.starts[line]!,
        b = next.starts[at]!
      const length = file.bytes.length - a
      return (
        length === next.bytes.length - b && length <= sharedBytes(file, next)
      )
    })
  )
}

export function closingKeys(
  tail?: Pick<PageEvent, "close" | "missing" | "auxLines">
) {
  return [
    ...(tail?.close?.keys ?? []),
    ...(tail?.missing ?? []),
    ...(tail?.auxLines ?? []).map((line) => line.key),
  ]
}

/** Backward transfer across one command. Read all outgoing dependencies
 * before killing definitions, since saved values can depend on each other. */
export function rewindReads(
  keys: Set<StateKey>,
  record: RecordEvent,
  page?: PageEvent
) {
  let mask = 0
  for (const row of record.rows ?? [])
    if (keys.has(row.key)) mask |= row.flags >>> 16
  for (const row of record.rows ?? []) if (row.flags & 2) keys.delete(row.key)
  if (page) {
    for (const row of record.rows ?? []) if (row.flags & 1) keys.add(row.key)
    for (const name of page.missing) keys.add(name)
  }
  for (let k = 0; k < 15; k++) if (mask & (1 << k)) keys.add(0x80030000 + k)
}

export function changedWrites(
  before: readonly WriteEvent[],
  after: readonly WriteEvent[],
  changed: Set<string>
) {
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const a = before[i],
      b = after[i]
    if (
      a &&
      b &&
      a.path === b.path &&
      a.generation === b.generation &&
      a.truncate === b.truncate &&
      a.at === b.at &&
      a.bytes?.length === b.bytes?.length &&
      !a.bytes?.some((v, j) => b.bytes![j] !== v)
    )
      continue
    if (a) changed.add(a.path)
    if (b) changed.add(b.path)
  }
}
