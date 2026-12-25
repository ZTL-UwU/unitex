import { projectIdSchema } from "@unitex/project-model"
import { expect, test } from "vitest"

import {
  isAmong,
  keyOf,
  partsOf,
  projectKeySchema,
  serverIdSchema,
} from "./project-key.ts"

const project = projectIdSchema.parse(crypto.randomUUID())
const [a, b] = [0, 1].map(() => serverIdSchema.parse(crypto.randomUUID()))

test("one ID names a different project here and on each server", () => {
  const keys = [keyOf(project), keyOf(project, a), keyOf(project, b)]
  expect(new Set(keys).size).toBe(3)
  for (const key of keys) expect(projectKeySchema.parse(key)).toBe(key)
  expect(keys.map((key) => partsOf(key).server)).toEqual([null, a, b])
  expect(keys.map((key) => partsOf(key).project)).toEqual(
    keys.map(() => project)
  )
  expect(keys.map((key) => isAmong(key, { server: a! }))).toEqual([
    false,
    true,
    false,
  ])
})

test.each([
  "",
  "..",
  `../${project}`,
  `${project}/..`,
  `${a}.`,
  `.${project}`,
  `${a}.${b}.${project}`,
  `${a}/${project}`,
  // The same folder on some disks.
  `${a}.${project}`.toUpperCase(),
  project.replace(/^./, "A"),
  `${project}\n`,
])("%j is no name of a project", (key) => {
  expect(projectKeySchema.safeParse(key).success).toBe(false)
})
