/**
 * An engine ends itself when its time is over. That needs its help, and some
 * loops never ask: those that only expand macros, and single calls of Lua's
 * library. So each worker says now and then that it still gets on, and whoever
 * waits for it can tell that it does not, and ends it.
 */
export type Beat =
  | "works"
  /** Waits for a file. Nobody knows how long that takes. */
  | "loads"
  | "idle"

/**
 * Seconds without a sign after which a worker is stuck, for a compile that can
 * take this long. A book of 450 pages is read in 4 seconds without one, and on a
 * slow computer in several times that.
 */
export const patienceFor = (timeoutMs: number) => Math.ceil(timeoutMs / 4000)
const interval = 500

/** Says that its worker gets on. */
export class Heart {
  readonly #send: (beat: Beat) => void
  #last: Beat = "idle"
  #sentAt = -Infinity

  constructor(send: (beat: Beat) => void) {
    this.#send = send
  }

  beat(beat: Beat) {
    const now = performance.now()
    if (beat === this.#last && now - this.#sentAt < interval) return
    this.#last = beat
    this.#sentAt = now
    this.#send(beat)
  }
}

/** Listens for the signs of another worker. */
export class Watch {
  readonly patience: number
  #last: Beat = "idle"
  #silence = 0
  #checkedAt = 0

  constructor(patience: number) {
    this.patience = patience
  }

  hear(beat: Beat) {
    this.#last = beat
    this.#silence = 0
  }

  /** To be asked at least every second. */
  get isStuck(): boolean {
    const now = performance.now()
    if (now - this.#checkedAt >= 1000) {
      this.#checkedAt = now
      // Counts, because the computer may have slept in between.
      this.#silence++
    }
    return this.#last === "works" && this.#silence > this.patience
  }
}
