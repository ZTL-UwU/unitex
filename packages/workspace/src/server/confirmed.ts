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

/** Whether the server has all that is in one Yjs update. */
export const hasUpdate = (confirmed: Confirmed, update: Uint8Array): boolean =>
  rangesOf(Y.decodeUpdate(update)).every(([part, client, ...range]) =>
    covers(confirmed[part].get(client), ...range)
  )

/** Whether the document has at least the beginning of what is in the update. */
export const hasPartOf = (doc: Y.Doc, update: Uint8Array): boolean =>
  rangesOf(Y.decodeUpdate(update)).some(
    ([, client, start]) => start < Y.getState(doc.store, client)
  )

/**
 * An update without the edits that are in another one, or null if none are
 * left. One that is only partly in there stays.
 */
export function without(
  update: Uint8Array,
  removed: Uint8Array
): Uint8Array | null {
  const all = nothingConfirmed()
  addUpdate(all, removed)
  const { structs, ds } = Y.decodeUpdate(update)
  const isIn = (
    part: keyof Confirmed,
    client: number,
    clock: number,
    length: number
  ) => covers(all[part].get(client), clock, clock + length)

  const kept = new Map<number, typeof structs>()
  let isSame = true
  for (const struct of structs) {
    const { client, clock } = struct.id
    const isGap = struct instanceof Y.Skip
    const isRemoved = !isGap && isIn("edits", client, clock, struct.length)
    if (isRemoved) isSame = false
    const list = kept.get(client) ?? []
    // Yjs wants a gap only between two edits.
    if (!isGap && !isRemoved) list.push(struct)
    else if (list.length > 0) list.push(new Y.Skip(struct.id, struct.length))
    kept.set(client, list)
  }
  for (const [client, list] of kept) {
    while (list.at(-1) instanceof Y.Skip) list.pop()
    if (list.length === 0) kept.delete(client)
  }
  const deleted = [...ds.clients].flatMap(([client, list]) => {
    const left = list.filter(
      ({ clock, len }) => !isIn("deletions", client, clock, len)
    )
    if (left.length < list.length) isSame = false
    return left.length > 0 ? [[client, left] as const] : []
  })
  if (isSame) return update
  if (kept.size === 0 && deleted.length === 0) return null

  // As Yjs writes an update. All of its numbers have this one form.
  const encoder = new Y.UpdateEncoderV1()
  const write = (...numbers: number[]) => {
    for (const number of numbers) encoder.writeLen(number)
  }
  write(kept.size)
  for (const [client, list] of kept) {
    write(list.length, client, list[0]!.id.clock)
    for (const struct of list) struct.write(encoder, 0)
  }
  write(deleted.length)
  for (const [client, list] of deleted) {
    write(client, list.length)
    for (const { clock, len } of list) write(clock, len)
  }
  return encoder.toUint8Array()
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
