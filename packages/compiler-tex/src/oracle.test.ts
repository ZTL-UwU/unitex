import { test, expect } from "vitest"
import { requirePageOrder, requirePageList } from "../test/oracle.ts"
test("requires nonempty page lists in consecutive order", () => {
  expect(() => requirePageList({ number: 1 })).toThrow()
  expect(() =>
    requirePageList({ number: 1, bytes: new Uint8Array() })
  ).toThrow()
  expect(() => requirePageOrder([])).toThrow()
  expect(() => requirePageOrder([{ number: 1 }, { number: 3 }])).toThrow()
  expect(() => requirePageOrder([{ number: 1, glyphs: "" }])).toThrow()
})
