import { expect, test } from "vitest"
import { StaleNameTracker } from "./stale.ts"
import type { DifferingName } from "./types.ts"

function fixture() {
  const tracker = new StaleNameTracker()
  function join(page: number, ...differing: DifferingName[]) {
    tracker.recordJoin(
      {
        fromId: page,
        ontoId: page + 10,
        restartId: page,
        restartOrder: page,
        differing,
      },
      [5, 6, 7],
      (id) => id
    )
  }
  function read(id: number, key: string) {
    return tracker.checkReads(id, { rows: [{ key, flags: 1 }] }, (id) => id)
  }
  return { tracker, join, read }
}
const change = { key: "foo", flags: 6, before: 1n, after: 2n, until: Infinity }
test("a repeated assignment does not repair older heaps", () => {
  const { tracker, join, read } = fixture()
  join(2, change)
  join(4)
  expect(read(5, "foo")).toMatchObject({ ok: false, safeRestartId: 2 })
  join(4, { ...change, before: 2n, after: 3n })
  expect(tracker.staleAt(5).get("foo")?.held).toBe(1n)
  join(4, { ...change, before: 3n, after: 1n })
  expect(read(5, "foo").ok).toBe(true)
  expect(tracker.totalBytes).toBe(0)
})
test("an intervening assignment limits a join, including on new branches", () => {
  const { tracker, join, read } = fixture()
  join(4, change)
  join(2, { ...change, after: 3n, until: 6 })
  expect(read(5, "foo")).toMatchObject({ safeRestartId: 2 })
  expect(read(6, "foo")).toMatchObject({ safeRestartId: 4 })
  tracker.inherit(8, 6)
  tracker.inherit(9, 8, new Set(["foo"]))
  expect(read(8, "foo").ok).toBe(false)
  expect(read(9, "foo").ok).toBe(true)
  for (const id of [5, 6, 7, 8, 9]) tracker.deleteCheckpoint(id)
  expect(tracker.totalBytes).toBe(0)
})
test("missing differs from zero, and missing lookups require replay", () => {
  const { tracker, join } = fixture()
  join(2, { ...change, before: undefined, after: 0n })
  join(3, { ...change, before: 0n, after: 1n })
  expect(tracker.checkReads(6, { missing: ["foo"] }, (id) => id)).toMatchObject(
    { ok: false, safeRestartId: 3 }
  )
  join(3, { ...change, before: 1n, after: undefined })
  expect(tracker.staleAt(6).size).toBe(0)
})
test("always-compared slots block without a row and choose the earliest restart", () => {
  const { tracker, join } = fixture()
  join(2, change)
  join(3, { ...change, key: 0xc0000001, flags: 15 })
  expect(tracker.checkReads(6, {}, (id) => id)).toMatchObject({
    ok: false,
    safeRestartId: 3,
  })
  expect(tracker.checkReads(6, { missing: ["foo"] }, (id) => id)).toMatchObject(
    { ok: false, safeRestartId: 2 }
  )
})
