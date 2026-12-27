import { routes } from "@unitex/server-api"

import type { FormProblem } from "../server-problem.ts"
import type { Text } from "../text.ts"
import type { FormValues } from "./form.tsx"

/** The first field that the server would not accept, or null. */
export function checkForm(
  kind: "signIn" | "signUp" | "changePassword",
  values: FormValues,
  text: Text
): FormProblem | null {
  const { error } = routes[kind].body.safeParse(values)
  const messages: Record<string, string> = {
    name: values["name"]?.trim() ? whyNotAName(error, text) : text.nameNeeded,
    email: text.emailNotValid,
    password: text.newPasswordNotValid,
    next: text.newPasswordNotValid,
  }
  // The server takes an empty one, and says that it is wrong.
  const needed: Record<string, string> = {
    setupCode: text.setupCodeNeeded,
    current: text.passwordNeeded,
    ...(kind === "signIn" && { password: text.passwordNeeded }),
  }
  const refused = new Set(error?.issues.map(({ path }) => String(path[0])))
  // In the order of the form, so that the first one gets the focus.
  for (const [field, value] of Object.entries(values)) {
    if (value === "" && needed[field]) {
      return { field, message: needed[field] }
    }
    if (refused.has(field)) {
      return { field, message: messages[field] ?? text.passwordNeeded }
    }
  }
  return null
}

/** Why the server refuses a name that is not empty. `error` is of its schema. */
export function whyNotAName(
  error:
    { issues: readonly { path: PropertyKey[]; code?: string }[] } | undefined,
  text: Text
): string {
  const tooLong = error?.issues.find(
    ({ path, code }) => path[0] === "name" && code === "too_big"
  )
  return tooLong && "maximum" in tooLong
    ? text.nameTooLong(Number(tooLong.maximum))
    : text.nameNotAllowed
}
