import { closingKeys, rewindReads } from "./comparison.ts"
import type { IndexedPage } from "./live-stop.ts"
import type { StateKey, StepResult } from "./types.ts"

const base = 0x80030000

/** Evidence for a suffix depends only on the old timeline. Share it across
 * candidates and edits. A splice creates a new index and a new summary. */
export class Suffix {
  readonly lastRead = new Map<string, number>()
  readonly lastWrite = new Map<StateKey, number>()
  readonly #pages: readonly IndexedPage[]
  readonly #tail: StepResult["tail"]
  #levels?: Uint16Array

  constructor(pages: readonly IndexedPage[], tail: StepResult["tail"]) {
    this.#pages = pages
    this.#tail = tail
    for (const { page, record, number } of pages) {
      for (const path of page.reads ?? []) this.lastRead.set(path, number)
      for (const { key } of record.auxLines ?? [])
        this.lastWrite.set(key, number)
    }
    for (const path of tail?.reads ?? []) this.lastRead.set(path, Infinity)
  }

  /** Ordinary incoming reads and kills are already in the key histories.
   * Rewinding also propagates dependencies back to 15 input line levels.
   * The transfer distributes over union, including the closing reads. */
  usesLine(onto: number, key: StateKey) {
    if (typeof key !== "number" || key < base || key >= base + 15) return false
    if (!this.#levels) {
      const levels = (this.#levels = new Uint16Array(this.#pages.length))
      const keys = new Set(closingKeys(this.#tail))
      for (let i = this.#pages.length - 1; i >= 0; i--) {
        const p = this.#pages[i]!
        rewindReads(keys, p.record, p.page)
        let mask = 0
        for (let k = 0; k < 15; k++) if (keys.has(base + k)) mask |= 1 << k
        levels[i] = mask
      }
    }
    return !!(this.#levels[onto]! & (1 << (key - base)))
  }
}
