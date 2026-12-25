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
  const messages: Record<string, string> = {
    name: values["name"]?.trim() ? text.nameNotAllowed : text.nameNeeded,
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
  const refused = new Set(
    routes[kind].body
      .safeParse(values)
      .error?.issues.map(({ path }) => String(path[0]))
  )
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
