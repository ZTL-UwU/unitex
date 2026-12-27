import { randomInt } from "node:crypto"

import {
  cursorColors,
  parseAwarenessState,
  type CursorColor,
} from "@unitex/monaco-yjs/awareness"

import { presenceMessage, type PresenceEntry } from "./protocol.ts"
import type { Member } from "./room.ts"

/** Everything that changed in this time goes out at once. */
const COLLECT_MS = 50
/** Clients forget whoever they have not heard of for 30 seconds. */
const RENEW_MS = 15_000

/**
 * What the others know a connection by. A client's own ID is below, so nobody
 * can receive someone else's state under their own. They start elsewhere each
 * time, because clients ignore old numbers of `clock` for an ID they know, and
 * the clock of the computer can go back.
 */
let nextId = 2 ** 32 + randomInt(2 ** 40)

interface Person {
  id: number
  /** What the client calls itself. Nobody else gets to know it. */
  client: number
  account: string
  color: CursorColor
  /** JSON */
  state: string
  /** When the others last heard of it. */
  announcedAt: number
}

/**
 * Who is there and where their carets are. Nothing of it is stored.
 *
 * Each connection speaks for one awareness client, the first that it names. The
 * others see it under an ID from here, so nobody can move, remove or take over
 * the caret of someone else. Who they are is written here, and nobody hears of
 * their own other windows.
 */
export class Presence {
  private readonly people = new Map<Member, Person>()
  /** Who has news for the others, by ID. Null if they left. */
  private readonly changed = new Map<number, Person | null>()
  private timer: NodeJS.Timeout | undefined
  /** Clients ignore a state whose number is not higher than the last. */
  private clock = 0

  private readonly address: string
  private readonly members: ReadonlySet<Member>

  constructor(address: string, members: ReadonlySet<Member>) {
    this.address = address
    this.members = members
  }

  /** `state` is what the client sent, or null if it leaves. */
  set(member: Member, client: number, state: unknown): void {
    const known = this.people.get(member)
    // Such as that it has not heard of someone else for long.
    if (known && known.client !== client) return
    if (state === null) return this.remove(member)
    if (typeof state !== "object") return
    const { id: account, name } = member.account
    const color = this.colorOf(account)
    const user = { id: account, name, color, isReader: !member.mayWrite }
    const checked = parseAwarenessState({ ...state, user })
    if (!checked) return
    // After a lost connection, the old one can still be here for a while.
    for (const [other, person] of this.people) {
      if (other === member) continue
      if (person.client === client && person.account === account) {
        this.remove(other)
      }
    }
    this.announce(member, {
      id: known?.id ?? nextId++,
      client,
      account,
      color,
      state: JSON.stringify(checked),
      announcedAt: Date.now(),
    })
  }

  /** The client that the member speaks for, if the others see it. */
  clientOf(member: Member): number | undefined {
    return this.people.get(member)?.client
  }

  /** What the member may do has changed. */
  update(member: Member): void {
    const person = this.people.get(member)
    if (person) this.set(member, person.client, JSON.parse(person.state))
  }

  /**
   * The member is there. Clients say so too, but browsers hold up the timers of
   * a hidden window for a minute, and its owner would come and go.
   */
  renew(member: Member): void {
    const person = this.people.get(member)
    const now = Date.now()
    if (!person || person.announcedAt > now - RENEW_MS) return
    this.announce(member, { ...person, announcedAt: now })
  }

  remove(member: Member): void {
    const person = this.people.get(member)
    if (!person) return
    this.people.delete(member)
    this.changed.set(person.id, null)
    this.sendSoon()
  }

  /** Tells someone new who is there. */
  greet(member: Member): void {
    this.send(
      [member],
      [...this.people.values()].map((person) => [person.id, person])
    )
  }

  end(): void {
    clearTimeout(this.timer)
  }

  /**
   * The same for all windows of an account. No two people have the same one
   * while there are enough. People mostly keep theirs from day to day, because
   * their ID decides where the search begins.
   */
  private colorOf(account: string): CursorColor {
    const taken = new Map<string, CursorColor>()
    for (const person of this.people.values()) {
      if (person.account === account) return person.color
      taken.set(person.account, person.color)
    }
    const users = (color: CursorColor) =>
      [...taken.values()].filter((other) => other === color).length
    const first = parseInt(account.slice(0, 8), 16) % cursorColors.length
    return [
      ...cursorColors.slice(first),
      ...cursorColors.slice(0, first),
    ].reduce((best, color) => (users(color) < users(best) ? color : best))
  }

  private announce(member: Member, person: Person): void {
    this.people.set(member, person)
    this.changed.set(person.id, person)
    this.sendSoon()
  }

  private sendSoon(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      const news = [...this.changed]
      this.changed.clear()
      this.send(this.members, news)
    }, COLLECT_MS)
  }

  private send(
    members: Iterable<Member>,
    news: [number, Person | null][]
  ): void {
    // Higher also for someone who heard the same before. After a lost
    // connection, they have forgotten the people, and still know the numbers.
    const clock = (this.clock = Math.max(Date.now(), this.clock + 1))
    for (const member of members) {
      const entries = news.flatMap(([client, person]): PresenceEntry[] =>
        person?.account === member.account.id
          ? []
          : [{ client, clock, state: person?.state ?? "null" }]
      )
      if (entries.length) member.send(presenceMessage(this.address, entries))
    }
  }
}
