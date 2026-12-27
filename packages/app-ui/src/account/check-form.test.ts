import { expect, test } from "vitest"

import { english as text } from "../text.ts"
import { checkForm } from "./check-form.ts"

test("says what is wrong with a name", () => {
  const messageFor = (name: string) =>
    checkForm(
      "signUp",
      { name, email: "ann@example.com", password: "correct horse" },
      text
    )?.message
  expect(messageFor("a".repeat(100))).toBeUndefined()
  expect(messageFor("a".repeat(101))).toBe(text.nameTooLong(100))
  expect(messageFor("Ann\u202e")).toBe(text.nameNotAllowed)
  expect(messageFor(" ")).toBe(text.nameNeeded)
})
