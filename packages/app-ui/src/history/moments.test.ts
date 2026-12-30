import type { Sitting } from "@unitex/history"
import type { NamedVersion } from "@unitex/project-model"
import { describe, expect, test } from "vitest"

import {
  groupSittings,
  makeNames,
  makeTimeline,
  orderedRange,
  rangeOf,
  startingRange,
} from "./moments.ts"
import { englishOfHistory } from "./text.ts"
import type { HistoryData, HistoryPerson } from "./types.ts"

const at = (month: number, day: number, hour = 12) =>
  new Date(2026, month - 1, day, hour).getTime()
const now = new Date(at(12, 29))

const sitting = (from: number, to: number, start: number): Sitting => ({
  from,
  to,
  start,
  end: start + 30 * 60_000,
  authors: [],
  files: [],
  title: null,
})
const version = (seq: number, name: string, createdAt: number) =>
  ({
    id: name,
    seq,
    name,
    createdAt,
    createdBy: null,
  }) as unknown as NamedVersion

const history = {
  latest: 30,
  earliest: 0,
  sittings: [
    sitting(0, 10, at(10, 1)),
    sitting(10, 20, at(12, 15)),
    sitting(20, 30, at(12, 29, 9)),
  ],
  versions: [
    version(10, "Sent", at(10, 5)),
    version(20, "Late", at(12, 29, 11)),
  ],
  lastVisit: null,
} as unknown as HistoryData
const timeline = makeTimeline(history, englishOfHistory, now)

describe("what the history opens with", () => {
  test("since the last visit, or else the last sitting", () => {
    const lastVisit = { seq: 12, at: at(12, 16), changedBy: [] }
    expect(startingRange({ ...history, lastVisit }, "edit")).toEqual({
      from: 12,
      to: null,
    })
    const seen = { ...lastVisit, seq: 30 }
    expect(startingRange({ ...history, lastVisit: seen }, "edit")).toEqual({
      from: 20,
      to: null,
    })
  })
  test("the newest version for viewers, or nothing", () => {
    expect(startingRange(history, "read")).toEqual({ from: 20, to: null })
    expect(startingRange({ ...history, versions: [] }, "read")).toBeNull()
    expect(startingRange({ ...history, sittings: [] }, "edit")).toBeNull()
  })
})

test("the last sitting goes up to now", () => {
  expect(rangeOf(history.sittings[1]!, 30)).toEqual({ from: 10, to: 20 })
  expect(rangeOf(history.sittings[2]!, 30)).toEqual({ from: 20, to: null })
})

test("two moments are put in order", () => {
  expect(orderedRange(10, 20, 30)).toEqual({ from: 10, to: 20 })
  expect(orderedRange(20, 10, 30)).toEqual({ from: 10, to: 20 })
  expect(orderedRange(10, 10, 30)).toEqual({ from: 10, to: null })
  expect(orderedRange(30, 10, 30)).toEqual({ from: 10, to: null })
  expect(orderedRange(10, 30, 30)).toEqual({ from: 10, to: null })
})

describe("names of moments", () => {
  test("by version, by time, and now", () => {
    expect(timeline.nameOf(null)).toBe("Now")
    expect(timeline.nameOf(30)).toBe("Now")
    expect(timeline.nameOf(10)).toBe("Sent")
    expect(timeline.nameOf(0)).toBe("The beginning")
  })
  test("a version is from when it got its name", () => {
    expect(timeline.timeOf(10)).toBe(at(10, 5))
  })
  test("but not if more was written before that", () => {
    expect(timeline.timeOf(20)).toBe(history.sittings[1]!.end)
  })
})

test("sittings are listed by day for two weeks, then by month", () => {
  const groups = groupSittings(history.sittings, now)
  expect(groups.map(({ type, key }) => `${type} ${key}`)).toEqual([
    "day 2026-12-29",
    "day 2026-12-15",
    "month 2026-10",
  ])
})

describe("names of people", () => {
  const person = (id: string, name: string): HistoryPerson => ({
    id,
    name,
    color: 1,
  })
  const people = [
    person("a", "Ana Ruiz"),
    person("b", "Ana Weber"),
    person("c", "Tom Reyes"),
  ]
  const names = makeNames(people, "c", englishOfHistory)

  test("oneself is last, and two with one name keep both", () => {
    expect(names.sayShort(["c", "a"])).toBe("Ana Ruiz and you")
    expect(makeNames(people, "a", englishOfHistory).sayShort(["c"])).toBe("Tom")
  })
  test("somebody unknown is there too", () => {
    expect(names.sayShort([null, "b"])).toBe("Ana Weber and Someone")
  })
  test("one person sees no names", () => {
    expect(names.isShown).toBe(true)
    expect(makeNames([people[0]!], "a", englishOfHistory).isShown).toBe(false)
  })
})
