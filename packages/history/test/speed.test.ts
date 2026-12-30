import { expect, test } from "vitest"

import { openHistory } from "../src/index.ts"
import { writeBook } from "./book.ts"
import { changesOf } from "./helpers.ts"

// Another computer, or one that is busy, can be much slower. With
// `UNITEX_HISTORY_SPEED=1` the limits are those of docs/HISTORY_PLAN.md, and
// the times are printed.
const isMeasured = Boolean(process.env.UNITEX_HISTORY_SPEED)
const patience = isMeasured ? 1 : 10

test(
  "a year of work on a book is opened and compared",
  { timeout: 120_000 },
  () => {
    const { parts, size, updates } = writeBook()
    expect(size).toBeGreaterThan(1_500_000)
    const times: Record<string, number> = {}
    const measure = <T>(name: string, limit: number, run: () => T): T => {
      const start = performance.now()
      const result = run()
      times[name] = Math.round(performance.now() - start)
      expect(times[name], name).toBeLessThan(limit * patience)
      return result
    }

    const history = measure("open", 2000, () => {
      const opened = openHistory(parts)
      opened.sittings()
      return opened
    })
    const { latest } = history
    const at = (share: number) => Math.round(latest * share)
    const compare = (name: string, from: number, to: number) =>
      measure(name, 200, () => changesOf(history.compare(from, to)).length)
    // The hardest one first, before anything is warm.
    const changes = compare("the whole year", 1, latest)
    compare("half a year", at(0.5), latest)
    compare("the last month", at(0.92), latest)
    compare("the last week", at(0.98), latest)
    compare("two older moments", at(0.4), at(0.8))
    measure("everything that was deleted", 1000, () =>
      history.deletedPassages()
    )
    measure("search", 200, () => history.search("river push"))
    measure("a new window", 200, () => {
      history.add(parts.filter(({ seq }) => seq === latest))
      history.sittings()
    })
    expect(changes).toBeGreaterThan(1000)
    if (isMeasured) {
      console.log({ size, updates, parts: parts.length, changes, times })
    }
  }
)

// Vitest runs in Node.
declare const console: { log(value: unknown): void }
declare const performance: { now(): number }
declare const process: { env: Record<string, string | undefined> }
