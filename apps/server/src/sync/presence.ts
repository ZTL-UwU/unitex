import { parseAwarenessState } from "@unitex/monaco-yjs/awareness"
import type { Account } from "@unitex/server-api"

import { presenceMessage, type PresenceEntry } from "./protocol.ts"
import type { Member } from "./room.ts"

/** Everything that changed in this time goes out at once. */
const COLLECT_MS = 50

interface Person extends PresenceEntry {
  member: Member
  account: string
}

/**
 * Who is there and where their carets are. Nothing of it is stored.
 *
 * Each connection speaks for one awareness client, the first that it names and
 * that nobody else has. So nobody can move or remove the caret of someone else.
 */
export class Presence {
  private readonly people = new Map<number, Person>()
  private readonly changed = new Set<number>()
  private timer: NodeJS.Timeout | undefined
  /**
   * Clients ignore a state whose number is not higher than the last, also when
   * someone comes back after a restart of the server. So use the time.
   */
  private clock = 0

  private readonly address: string
  private readonly members: ReadonlySet<Member>

  constructor(address: string, members: ReadonlySet<Member>) {
    this.address = address
    this.members = members
  }

  /** `state` is what the client sent, or null if it leaves. */
  set(member: Member, { id, name }: Account, client: number, state: unknown) {
    const holder = this.people.get(client)
    // After a lost connection, the old one can still be here for a while.
    if (holder && holder.member !== member && holder.account !== id) return
    if (state === null) {
      if (holder?.member === member) this.delete(client)
      return
    }
    for (const [other, person] of this.people) {
      if (person.member === member && other !== client) return
    }
    if (typeof state !== "object") return
    const { user } = state as { user?: object }
    const checked = parseAwarenessState({ ...state, user: { ...user, name } })
    if (!checked) return
    this.people.set(client, {
      client,
      clock: this.nextClock(),
      state: JSON.stringify(checked),
      member,
      account: id,
    })
    this.announce(client)
  }

  remove(member: Member): void {
    for (const [client, person] of this.people) {
      if (person.member === member) this.delete(client)
    }
  }

  /** Tells someone new who is there. */
  greet(member: Member): void {
    this.send(member, [...this.people.values()])
  }

  end(): void {
    clearTimeout(this.timer)
  }

  private delete(client: number): void {
    this.people.delete(client)
    this.announce(client)
  }

  private nextClock(): number {
    return (this.clock = Math.max(Date.now(), this.clock + 1))
  }

  private announce(client: number): void {
    this.changed.add(client)
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      const entries = Array.from(
        this.changed,
        (client): PresenceEntry =>
          this.people.get(client) ?? {
            client,
            clock: this.nextClock(),
            state: "null",
          }
      )
      this.changed.clear()
      for (const member of this.members) this.send(member, entries)
    }, COLLECT_MS)
  }

  private send(member: Member, entries: PresenceEntry[]): void {
    // A client that got its own state back would forget what it did meanwhile.
    const others = entries.filter(
      ({ client }) => this.people.get(client)?.member !== member
    )
    if (others.length) member.send(presenceMessage(this.address, others))
  }
}
