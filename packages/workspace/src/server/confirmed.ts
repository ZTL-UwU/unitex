import * as Y from "yjs"

/**
 * For each client of a document, which of its edits: `[start, end, start, …]`,
 * in order and with gaps between them. IndexedDB stores it as it is.
 */
type Ranges = Map<number, number[]>

/**
 * The edits that the server is known to have. It only grows, and only by two
 * facts: the server sent an edit, or it acknowledged everything that was
 * waiting. Whatever a document has beyond it is unsent.
 */
export interface Confirmed {
  edits: Ranges
  deletions: Ranges
}

export const nothingConfirmed = (): Confirmed => ({
  edits: new Map(),
  deletions: new Map(),
})

type Range = [part: keyof Confirmed, client: number, start: number, end: number]

function rangesOf({ structs, ds }: ReturnType<typeof Y.decodeUpdate>): Range[] {
  const ranges: Range[] = []
  for (const struct of structs) {
    // Stands for what the update does not have.
    if (struct instanceof Y.Skip) continue
    const { client, clock } = struct.id
    ranges.push(["edits", client, clock, clock + struct.length])
  }
  for (const [client, deleted] of ds.clients) {
    for (const { clock, len } of deleted) {
      ranges.push(["deletions", client, clock, clock + len])
    }
  }
  return ranges
}

/** Adds what is in one Yjs update. */
export function addUpdate(confirmed: Confirmed, update: Uint8Array): void {
  for (const [part, ...range] of rangesOf(Y.decodeUpdate(update))) {
    add(confirmed[part], ...range)
  }
}

/** Two windows each know something that the other may not have heard. */
export function joinConfirmed(a: Confirmed, b: Confirmed): Confirmed {
  const joined = structuredClone(a)
  for (const part of ["edits", "deletions"] as const) {
    for (const [client, ranges] of b[part]) {
      for (let i = 0; i < ranges.length; i += 2) {
        add(joined[part], client, ranges[i]!, ranges[i + 1]!)
      }
    }
  }
  return joined
}

/** Whether the server has all that is in the document. */
export function isConfirmed(doc: Y.Doc, known: Confirmed | null): boolean {
  const confirmed = known ?? nothingConfirmed()
  const { edits, deletions } = confirmed
  const { sv, ds } = Y.snapshot(doc)
  for (const [client, clock] of sv) {
    if (clock > 0 && !covers(edits.get(client), 0, clock)) return false
  }
  for (const [client, deleted] of ds.clients) {
    const known = deletions.get(client)
    for (const { clock, len } of deleted) {
      if (!covers(known, clock, clock + len)) return false
    }
  }
  // What it has and cannot show yet.
  const { pendingStructs, pendingDs } = doc.store
  for (const update of [pendingStructs?.update, pendingDs]) {
    if (!update) continue
    for (const [part, client, ...range] of rangesOf(Y.decodeUpdateV2(update))) {
      if (!covers(confirmed[part].get(client), ...range)) return false
    }
  }
  return true
}

/** Where the first range is that ends at `at` or later. */
function find(ranges: number[], at: number): number {
  let [low, high] = [0, ranges.length / 2]
  while (low < high) {
    const middle = (low + high) >> 1
    if (ranges[2 * middle + 1]! < at) low = middle + 1
    else high = middle
  }
  return 2 * low
}

function add(all: Ranges, client: number, start: number, end: number): void {
  const ranges = all.get(client)
  if (!ranges) return void all.set(client, [start, end])
  const from = find(ranges, start)
  let to = from
  // Those that overlap or touch it become one with it.
  while (to < ranges.length && ranges[to]! <= end) to += 2
  if (to > from) {
    start = Math.min(start, ranges[from]!)
    end = Math.max(end, ranges[to - 1]!)
  }
  ranges.splice(from, to - from, start, end)
}

function covers(ranges: number[] | undefined, start: number, end: number) {
  if (!ranges) return false
  const at = find(ranges, end)
  return at < ranges.length && ranges[at]! <= start
}
