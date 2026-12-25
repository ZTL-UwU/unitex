import { MemoryBlobStore } from "@unitex/project-model/memory"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"

import { createAuth } from "../src/accounts.ts"
import { createApp } from "../src/app.ts"
import type { Database } from "../src/database.ts"
import { createSync } from "../src/sync/sync.ts"
import { openTestDatabase, SETUP_CODE, testConfig } from "./server.ts"

function appOn(db: Database, healthTimeoutMs?: number) {
  const auth = createAuth(db, testConfig, SETUP_CODE)
  const parts = { config: testConfig, db, auth, blobs: new MemoryBlobStore() }
  return createApp({
    ...parts,
    packages: async () => null,
    sync: createSync(parts),
    healthTimeoutMs,
  })
}

describe("GET /api/health", () => {
  // One for all, because starting it takes seconds on a busy computer.
  let opened: Awaited<ReturnType<typeof openTestDatabase>>
  let db: Database
  beforeAll(async () => {
    opened = await openTestDatabase()
    db = opened.db
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(() => opened.close())

  test("answers 200 without signing in and reveals no version", async () => {
    const app = appOn(db)
    const response = await app.request("/api/health")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ ok: true })
  })

  test("answers 503 without error details when the database fails", async () => {
    vi.spyOn(db, "execute").mockRejectedValueOnce(
      new Error("password authentication failed for user unitex")
    )
    const app = appOn(db)
    const response = await app.request("/api/health")
    expect(response.status).toBe(503)
    const text = await response.text()
    expect(JSON.parse(text)).toEqual({ ok: false })
    expect(text).not.toContain("password")
  })

  test("reuses one hung query instead of piling up connections", async () => {
    let release!: () => void
    const hung = new Promise<never>((resolve) => {
      release = () => resolve(undefined as never)
    })
    const execute = vi.spyOn(db, "execute").mockReturnValueOnce(hung as never)
    const app = appOn(db, 50)

    const [first, second] = await Promise.all([
      app.request("/api/health"),
      app.request("/api/health"),
    ])
    const third = await app.request("/api/health")

    expect(first.status).toBe(503)
    expect(second.status).toBe(503)
    expect(third.status).toBe(503)
    expect(execute).toHaveBeenCalledTimes(1)

    release()
    await hung
    await Promise.resolve()
    const recovered = await app.request("/api/health")
    expect(recovered.status).toBe(200)
    expect(execute).toHaveBeenCalledTimes(2)
  })
})
