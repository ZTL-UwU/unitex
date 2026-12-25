import { MemoryBlobStore } from "@unitex/project-model/memory"
import { describe, expect, test, vi } from "vitest"

import { createAuth } from "../src/accounts.ts"
import { createApp } from "../src/app.ts"
import { openTestDatabase, SETUP_CODE, testConfig } from "./server.ts"

describe("GET /api/health", () => {
  test("answers 200 without signing in and reveals no version", async () => {
    const { db, close } = await openTestDatabase()
    try {
      const app = createApp({
        config: testConfig,
        db,
        auth: createAuth(db, testConfig, SETUP_CODE),
        blobs: new MemoryBlobStore(),
        packages: async () => null,
      })
      const response = await app.request("/api/health")
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      expect(await response.json()).toEqual({ ok: true })
    } finally {
      await close()
    }
  })

  test("answers 503 without error details when the database fails", async () => {
    const { db, close } = await openTestDatabase()
    try {
      vi.spyOn(db, "execute").mockRejectedValueOnce(
        new Error("password authentication failed for user unitex")
      )
      const app = createApp({
        config: testConfig,
        db,
        auth: createAuth(db, testConfig, SETUP_CODE),
        blobs: new MemoryBlobStore(),
        packages: async () => null,
      })
      const response = await app.request("/api/health")
      expect(response.status).toBe(503)
      const text = await response.text()
      expect(JSON.parse(text)).toEqual({ ok: false })
      expect(text).not.toContain("password")
    } finally {
      await close()
    }
  })

  test("reuses one hung query instead of piling up connections", async () => {
    const { db, close } = await openTestDatabase()
    try {
      let release!: () => void
      const hung = new Promise<never>((resolve) => {
        release = () => resolve(undefined as never)
      })
      const execute = vi.spyOn(db, "execute").mockReturnValueOnce(hung as never)
      const app = createApp({
        config: testConfig,
        db,
        auth: createAuth(db, testConfig, SETUP_CODE),
        blobs: new MemoryBlobStore(),
        packages: async () => null,
        healthTimeoutMs: 50,
      })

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
    } finally {
      await close()
    }
  })
})
