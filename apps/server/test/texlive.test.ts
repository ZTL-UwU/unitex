import { mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { hashContent } from "@unitex/project-model"
import { afterAll, beforeAll, expect, test } from "vitest"

import { MAX_BYTES } from "../src/packages/download.ts"
import { startServer, type TestServer } from "./server.ts"

const data = new TextEncoder().encode("sample object")
const hash = await hashContent(data)
const prefix = "/api/v1/texlive/"
let server: TestServer
let folder: string

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "texlive-"))
  await writeFile(join(folder, hash), data)
  server = await startServer({ texliveFolder: folder })
})
afterAll(async () => {
  await server.close()
  await rm(folder, { recursive: true })
})

test("only successful objects are public and immutable", async () => {
  const browser = server.browser()
  const response = await browser.fetch(prefix + hash)
  expect(response.headers.get("cache-control")).toBe(
    "public, max-age=31536000, immutable"
  )
  expect(response.headers.get("content-type")).toBe("application/octet-stream")
  expect(await response.bytes()).toEqual(data)
  expect(
    (await browser.fetch("/api/v1/sign-in/options")).headers.get(
      "cache-control"
    )
  ).toBe("no-store")
  for (const name of [
    hash.toUpperCase(),
    hash + "0",
    "%2e%2e%2f" + hash,
    "x/" + hash,
    hash + "%00",
  ]) {
    const bad = await browser.fetch(prefix + name)
    expect([400, 404]).toContain(bad.status)
    expect(bad.headers.get("cache-control")).toBe("no-store")
  }
})

test("missing, linked and oversized objects are not served", async () => {
  const large = "a".repeat(64)
  const link = "b".repeat(64)
  await writeFile(join(folder, large), "")
  await truncate(join(folder, large), MAX_BYTES + 1)
  await symlink(hash, join(folder, link))
  for (const name of [large, link, "c".repeat(64)]) {
    const response = await server.browser().fetch(prefix + name)
    expect(response.status).toBe(404)
    expect(response.headers.get("cache-control")).toBe("no-store")
  }
})

test("a burst is bounded, and a different client can still read", async () => {
  const browser = server.browser()
  const responses = Promise.all(
    Array.from({ length: 450 }, async () => {
      const response = await browser.fetch(prefix + hash)
      if (response.ok) expect(await response.bytes()).toEqual(data)
      return response.status
    })
  )
  expect(
    await server.browser().client.getTexliveObject({ params: { hash } })
  ).toEqual(data)
  const statuses = await responses
  expect(statuses).toContain(429)
  expect(statuses.filter((s) => s === 200).length).toBeGreaterThanOrEqual(400)
})

test("a class behind one address can open a project at the same moment", async () => {
  // Five objects ahead of time, and one for each of the two workers.
  const statuses = await Promise.all(
    Array.from({ length: 40 * 7 }, async () => {
      const response = await server.browser().fetch(prefix + hash)
      await response.bytes()
      return response.status
    })
  )
  expect(new Set(statuses)).toEqual(new Set([200]))
})
