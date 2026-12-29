import * as Y from "yjs"

import type { Bytes } from "./bytes.ts"

type Struct = ReturnType<typeof Y.decodeUpdate>["structs"][number]
export type DeleteSet = Y.Transaction["deleteSet"]

/**
 * The same update with neighbouring structs joined. `Y.mergeUpdates` keeps one
 * struct for each update it gets, so typed text would take a dozen bytes for
 * every time that it was stored. An update that cannot be read comes back as it
 * is.
 *
 * An update has, all numbers of variable length:
 *
 * 1. the number of clients, and for each the number of its structs, its ID, the
 *    clock of the first struct, and the structs. Their clocks have no gaps.
 * 2. the deletions, in the same bytes as a snapshot begins with.
 */
export function packUpdate(update: Uint8Array): Uint8Array {
  let decoded
  try {
    decoded = Y.decodeUpdate(update)
  } catch {
    return update
  }
  const clients: Struct[][] = []
  for (const struct of decoded.structs) {
    const structs = clients.at(-1)
    const last = structs?.at(-1)
    if (!structs || last?.id.client !== struct.id.client) {
      clients.push([struct])
    } else if (!join(last, struct)) structs.push(struct)
  }
  const encoder = new Y.UpdateEncoderV1()
  // Both write a number and nothing else, as Yjs does for lengths and clients.
  encoder.writeLen(clients.length)
  for (const structs of clients) {
    const { client, clock } = structs[0]!.id
    encoder.writeLen(structs.length)
    encoder.writeClient(client)
    encoder.writeLen(clock)
    for (const struct of structs) struct.write(encoder, 0)
  }
  return concat(
    encoder.toUint8Array(),
    encodeDeleted(Y.mergeDeleteSets([decoded.ds]))
  )
}

/**
 * Adds `b` to `a` if Yjs would, which has the same rules in `Item.mergeWith`.
 * There are two differences:
 *
 * - Whether they are deleted does not matter. The deletions name clocks, and
 *   Yjs divides a struct again where one begins or ends.
 * - Only text and what is left of deleted things is joined. Other values can be
 *   entries of a map, where a later one deletes the one before.
 */
function join(a: Struct, b: Struct): boolean {
  if (a.id.clock + a.length !== b.id.clock) return false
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
