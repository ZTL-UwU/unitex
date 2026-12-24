import { expect, test } from "vitest"

import { packageName } from "./index.ts"

test("loads", () => {
  expect(packageName).toBe("@unitex/compiler-texyon")
})
