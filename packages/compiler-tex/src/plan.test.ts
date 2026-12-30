import { expect, test } from "vitest"

import { isDraft, savesPage, startOf } from "./plan.ts"
import type { CheckpointRunner } from "./runner.ts"

/** A timeline of checkpoints, of which some are gone by now. */
const runnerWith = (count: number, good: number, gone: number[] = []) =>
  ({
    getTimeline: () => Array.from({ length: count }, (_, id) => ({ id })),
    info: (id: number) => (gone.includes(id) ? undefined : { id }),
    canStartFrom: (id: number) => id < good,
  }) as unknown as CheckpointRunner

test("a run starts at the last checkpoint that is still right", () => {
  for (let count = 0; count < 9; count++)
    for (let good = 0; good <= count; good++)
      expect(startOf(runnerWith(count, good), new Map())).toBe(
        good - 1 < 0 ? null : good - 1
      )
  expect(startOf(runnerWith(8, 6, [4, 5]), new Map())).toBe(3)
  expect(startOf(runnerWith(8, 6), new Map(), (id) => id < 2)).toBe(1)
})

test("the first run makes no PDF and saves few pages", () => {
  expect(isDraft(true, true)).toBe(true)
  expect(isDraft(false, true)).toBe(false)
  expect(isDraft(false, false)).toBe(true)
  const saved = (isFirst: boolean) =>
    Array.from({ length: 32 }, (_, i) => i + 1).filter((page) =>
      savesPage(page, isFirst)
    ).length
  expect([saved(true), saved(false)]).toEqual([4, 28])
})
