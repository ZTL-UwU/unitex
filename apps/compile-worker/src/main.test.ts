import { expect, test } from "vitest"

import { packageName } from "./main.ts"

test("loads", () => {
  expect(packageName).toBe("@unitex/compile-worker")
})
