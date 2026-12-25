import { expect, test } from "vitest"

import { whyNotStored } from "./not-stored.ts"
import { storageProblemOf } from "./storage-problem.ts"
import { english, englishOnDesktop } from "./text.ts"

function storageError(message: string) {
  const error = new Error(message)
  error.name = "StorageError"
  return error
}
const full = new DOMException("full", "QuotaExceededError")

test("tells what went wrong from the error", () => {
  for (const problem of ["newer", "damaged", "limit", "failed"]) {
    expect(storageProblemOf(storageError(problem))).toBe(problem)
  }
  expect(storageProblemOf(full)).toBe("full")
  // Only the storage's own words count.
  expect(storageProblemOf(new Error("damaged"))).toBe("failed")
  expect(storageProblemOf(storageError("unknown"))).toBe("failed")
  expect(storageProblemOf(null)).toBe("failed")
})

test("says something else for each reason", () => {
  for (const text of [english, englishOnDesktop]) {
    const errors = [
      full,
      ...["newer", "damaged", "limit", "failed"].map(storageError),
    ]
    const said = errors.map((error) => whyNotStored(error, text))
    expect(new Set(said).size).toBe(errors.length)
  }
})
