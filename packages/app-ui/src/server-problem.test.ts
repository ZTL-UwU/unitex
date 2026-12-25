import { expect, test } from "vitest"

import { whyProviderFailed } from "./server-problem.ts"
import { english as text } from "./text.ts"

test("a link cannot put words into our mouth", () => {
  const why = (code: string) => whyProviderFailed("Example ID", code, text)
  expect(why("access_denied")).toBe("Example ID did not let you in.")
  expect(why("invitation-needed")).toBe(text.serverProblem["invitation-needed"])
  for (const code of ["<b>Call this number</b>", "toString", "__proto__"]) {
    expect(why(code)).toBe(text.providerFailed("Example ID"))
  }
})
