import {
  createEncoder,
  toUint8Array,
  writeVarUint,
  writeVarUint8Array,
  writeVarString,
  type Encoder,
} from "lib0/encoding"

import { PROJECT_CHANGED } from "@unitex/server-api"

/**
 * The messages of `@hocuspocus/provider`, which are those of `y-protocols` with
 * an address before them and an answer to each edit. The address is the name of
 * the document.
 */
export const messages = {
  sync: 0,
  awareness: 1,
  auth: 2,
  queryAwareness: 3,
  stateless: 5,
  close: 7,
  syncStatus: 8,
  ping: 9,
  pong: 10,
} as const

/** Kinds of `messages.sync`. */
export const syncMessages = {
  /** What the sender has, so that the other can send the rest. */
  stateVector: 0,
  /** The rest. */
  missing: 1,
  /** One edit. */
  update: 2,
} as const

/** Kinds of `messages.auth`. */
const authMessages = { authenticated: 2 } as const

function message(
  address: string,
  type: number,
  write: (encoder: Encoder) => void
): Uint8Array {
  const encoder = createEncoder()
  writeVarString(encoder, address)
  writeVarUint(encoder, type)
  write(encoder)
  return toUint8Array(encoder)
}

export const syncMessage = (
  address: string,
  type: keyof typeof syncMessages,
  payload: Uint8Array
) =>
  message(address, messages.sync, (encoder) => {
    writeVarUint(encoder, syncMessages[type])
    writeVarUint8Array(encoder, payload)
  })

/** That one edit is safe. The provider takes no notice of the opposite. */
export const savedMessage = (address: string) =>
  message(address, messages.syncStatus, (encoder) => writeVarUint(encoder, 1))

export const roleMessage = (address: string, mayWrite: boolean) =>
  message(address, messages.auth, (encoder) => {
    writeVarUint(encoder, authMessages.authenticated)
    writeVarString(encoder, mayWrite ? "read-write" : "readonly")
  })

/** That the project has another name, or the client's owner another role. */
export const changedMessage = (address: string) =>
  message(address, messages.stateless, (encoder) =>
    writeVarString(encoder, PROJECT_CHANGED)
  )

/** One person's awareness state, or null when they left. */
export interface PresenceEntry {
  client: number
  clock: number
  /** JSON */
  state: string
}

export const presenceMessage = (address: string, entries: PresenceEntry[]) =>
  message(address, messages.awareness, (encoder) => {
    const update = createEncoder()
    writeVarUint(update, entries.length)
    for (const { client, clock, state } of entries) {
      writeVarUint(update, client)
      writeVarUint(update, clock)
      writeVarString(update, state)
    }
    writeVarUint8Array(encoder, toUint8Array(update))
  })

/** Has no address. The provider gives up a connection that is quiet for long. */
export const pingMessage = new Uint8Array([messages.ping])
