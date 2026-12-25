import { readFileSync } from "node:fs"
import { join } from "node:path"

import { projectListContract } from "@unitex/project-model/contract"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api"
import { afterAll, beforeAll, describe, expect, test } from "vitest"

import { migrationsFolder } from "../src/database.ts"
import { createProjectList } from "../src/project-list.ts"
import * as schema from "../src/schema.ts"
import { openTestDatabase } from "./server.ts"

test("the migrations make the tables of schema.ts", async () => {
  const read = (file: string) =>
    JSON.parse(readFileSync(join(migrationsFolder, "meta", file), "utf8"))
  const { idx } = read("_journal.json").entries.at(-1)
  const last = read(`${String(idx).padStart(4, "0")}_snapshot.json`)
  const missing = await generateMigration(last, generateDrizzleJson(schema))
  expect(missing, "run `pnpm --filter @unitex/server migration`").toEqual([])
})

describe("projects in Postgres", () => {
  let opened: Awaited<ReturnType<typeof openTestDatabase>>
  beforeAll(async () => {
    opened = await openTestDatabase()
  })
  afterAll(() => opened.close())

  const harness = {
    async open() {
      await opened.db.delete(schema.project)
      return createProjectList(opened.db)
    },
    reopen: async () => createProjectList(opened.db),
  }
  for (const { name, run } of projectListContract(harness)) test(name, run)
})
