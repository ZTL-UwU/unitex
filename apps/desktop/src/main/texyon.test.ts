import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { createTexyonConsent, texyonSource } from "./texyon.ts"

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "unitex-texyon-"))
})
afterEach(() => rmSync(folder, { recursive: true }))

const ask = vi.fn<(host: string) => Promise<"agreed" | "refused">>()
const create = (source: string) =>
  createTexyonConsent({ source, file: join(folder, "texyon.json"), ask })

test("there is no address yet, so nobody is asked", async () => {
  expect(texyonSource).toBe("")
  expect(await create(texyonSource)(true)).toBe("hidden")
  expect(ask).not.toHaveBeenCalled()
})

test("asks when the person wants it, keeps the answer, and asks again after a no", async () => {
  const source = "https://texyon.example/a.zip"
  expect(await create(source)(false)).toBe("open")
  ask.mockResolvedValueOnce("refused")
  expect(await create(source)(true)).toBe("refused")
  expect(ask).toHaveBeenCalledWith("texyon.example")
  expect(await create(source)(false)).toBe("refused")
  ask.mockResolvedValueOnce("agreed")
  expect(await create(source)(true)).toBe("agreed")
  expect(await create(source)(true)).toBe("agreed")
  expect(ask).toHaveBeenCalledTimes(2)
})
