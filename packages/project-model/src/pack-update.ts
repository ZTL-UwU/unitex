import * as Y from "yjs"

import type { Bytes } from "./bytes.ts"

type Struct = ReturnType<typeof Y.decodeUpdate>["structs"][number]
export type DeleteSet = Y.Transaction["deleteSet"]

/**
 * The same update with neighbouring structs joined. `Y.mergeUpdates` keeps one
 * struct for each update it gets, so typed text would take a dozen bytes for
 * every time that it was stored. An update that cannot be read comes back as it
 * is, and so does one that would not have the same clocks and deletions.
 *
 * An update has, all numbers of variable length:
 *
 * 1. the number of blocks, and for each the number of its structs, its client,
 *    the clock of the first struct, and the structs. Their clocks have no gaps.
 *    Yjs writes one block for a client, and of several it reads only the last.
 * 2. the deletions, in the same bytes as a snapshot begins with.
 */
export function packUpdate(update: Uint8Array): Uint8Array {
  let decoded
  try {
    decoded = Y.decodeUpdate(update)
  } catch {
    return update
  }
  // Before anything is joined, which changes the structs.
  const ranges = rangesOf(decoded.structs)
  const blocks: Struct[][] = []
  for (const struct of decoded.structs) {
    const structs = blocks.at(-1)
    const last = structs?.at(-1)
    if (!structs || !last || !isNext(last, struct)) blocks.push([struct])
    else if (!join(last, struct)) structs.push(struct)
  }
  // Two blocks of one client can look like one here, and mean something else.
  if (!startsWith(update, encodeNumber(blocks.length))) return update
  const encoder = new Y.UpdateEncoderV1()
  // Both write a number and nothing else, as Yjs does for lengths and clients.
  encoder.writeLen(blocks.length)
  for (const structs of blocks) {
    const { client, clock } = structs[0]!.id
    encoder.writeLen(structs.length)
    encoder.writeClient(client)
    encoder.writeLen(clock)
    for (const struct of structs) struct.write(encoder, 0)
  }
  const deleted = encodeDeleted(Y.mergeDeleteSets([decoded.ds]))
  const packed = concat(encoder.toUint8Array(), deleted)
  return hasSame(packed, ranges, deleted) ? packed : update
}

/** Whether an update has these clocks, from `rangesOf`, and deletions. */
export function hasSame(
  update: Uint8Array,
  ranges: readonly number[],
  deleted: Uint8Array
): boolean {
  try {
    const { structs, ds } = Y.decodeUpdate(update)
    return (
      isEqual(rangesOf(structs), ranges) &&
      isEqual(encodeDeleted(Y.mergeDeleteSets([ds])), deleted)
    )
  } catch {
    return false
  }
}

/** Client, first clock, length and whether it is a gap, for each stretch. */
export function rangesOf(structs: readonly Struct[]): number[] {
  const ranges: number[] = []
  let last: Struct | undefined
  for (const struct of structs) {
    const { id, length } = struct
    const isGap = struct instanceof Y.Skip
    if (last && isNext(last, struct) && last instanceof Y.Skip === isGap) {
      ranges[ranges.length - 2]! += length
    } else ranges.push(id.client, id.clock, length, Number(isGap))
    last = struct
  }
  return ranges
}

const isNext = (a: Struct, b: Struct) =>
  a.id.client === b.id.client && a.id.clock + a.length === b.id.clock

const isEqual = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && startsWith(a, b)

function startsWith(all: ArrayLike<number>, start: ArrayLike<number>) {
  for (let i = 0; i < start.length; i++) {
    if (all[i] !== start[i]) return false
  }
  return true
}

function encodeNumber(number: number): Uint8Array {
  const encoder = new Y.UpdateEncoderV1()
  encoder.writeLen(number)
  return encoder.toUint8Array()
}

/**
 * Adds `b`, which comes next, to `a` if Yjs would, which has the same rules in `Item.mergeWith`.
 * There are two differences:
 *
 * - Whether they are deleted does not matter. The deletions name clocks, and
 *   Yjs divides a struct again where one begins or ends.
 * - Only text and what is left of deleted things is joined. Other values can be
 *   entries of a map, where a later one deletes the one before.
 */
function join(a: Struct, b: Struct): boolean {
  if (a instanceof Y.Item && b instanceof Y.Item) {
    const canJoin =
      (a.content instanceof Y.ContentString &&
        b.content instanceof Y.ContentString) ||
      (a.content instanceof Y.ContentDeleted &&
        b.content instanceof Y.ContentDeleted)
    if (
      !canJoin ||
      !Y.compareIDs(b.origin, a.lastId) ||
      !Y.compareIDs(a.rightOrigin, b.rightOrigin) ||
      !a.content.mergeWith(b.content as never)
    ) {
      return false
    }
  } else if (
    !(a instanceof Y.GC && b instanceof Y.GC) &&
    !(a instanceof Y.Skip && b instanceof Y.Skip)
  ) {
    return false
  }
  a.length += b.length
  return true
}

/** A snapshot begins with deletions, and ends with a 0 if it has no more. */
export const encodeDeleted = (deleted: DeleteSet) =>
  Y.encodeSnapshot(Y.createSnapshot(deleted, new Map())).subarray(0, -1)

export function concat(a: Uint8Array, b: Uint8Array): Bytes {
  const bytes = new Uint8Array(a.length + b.length)
  bytes.set(a)
  bytes.set(b, a.length)
  return bytes
}
