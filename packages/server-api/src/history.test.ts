import type { Bytes, HistoryPart } from "@unitex/project-model"
import { expect, test } from "vitest"

import {
  decodeHistoryParts,
  encodeHistoryParts,
  encodeHistoryPartsStart,
} from "./history.ts"
import type { ProjectHistory } from "./routes.ts"

const summary: ProjectHistory = {
  latest: 3,
  versions: [],
  people: [{ id: "11111111-1111-4111-8111-111111111111", name: "Ann" }],
  lastVisit: { seq: 1, at: 1000 },
  changedBy: [],
  completeSince: { seq: 0, at: null },
}

const part: HistoryPart = {
  first: 1,
  seq: 3,
  start: 1000,
  end: 2000,
  user: "11111111-1111-4111-8111-111111111111",
  update: new Uint8Array([1, 2, 3]) as Bytes,
}

test("encodes and decodes a history summary with parts", () => {
  const bytes = encodeHistoryParts(summary, [part])
  expect(decodeHistoryParts(bytes)).toEqual({ summary, parts: [part] })
  expect(decodeHistoryParts(encodeHistoryParts(summary, []))).toEqual({
    summary,
    parts: [],
  })
  const start = encodeHistoryPartsStart(summary, [
    { ...part, bytes: part.update.length },
  ])
  const joined = new Uint8Array(start.length + part.update.length)
  joined.set(start)
  joined.set(part.update, start.length)
  expect(decodeHistoryParts(joined)).toEqual({ summary, parts: [part] })
  expect(() => decodeHistoryParts(bytes.subarray(0, -1))).toThrow()
  expect(() => decodeHistoryParts(new Uint8Array(3))).toThrow()
})

test("rejects an invalid summary", () => {
  const invalid = encodeHistoryParts(
    { ...summary, latest: -1 } as ProjectHistory,
    [part]
  )
  expect(() => decodeHistoryParts(invalid)).toThrow()
})
