import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { LinkRefusal } from "../messages.ts"
import { createLinkOpener } from "./link-opener.ts"

const ask = vi.fn<(address: string, site: string) => Promise<boolean>>()
const open = vi.fn<(address: string) => Promise<void>>()
const refused = vi.fn<(refusal: LinkRefusal) => void>()
const create = () => createLinkOpener({ file, ask, open, refused })
let folder: string
let file: string

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  ask.mockReset().mockResolvedValue(true)
  open.mockReset().mockResolvedValue()
  refused.mockReset()
  folder = await mkdtemp(join(tmpdir(), "unitex-links-"))
  file = join(folder, "sites.json")
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(folder, { recursive: true })
})

/** Clicks one link after the other, with time between them. */
async function click(...links: string[]) {
  const { openLink } = create()
  for (const link of links) {
    await openLink(link)
    vi.advanceTimersByTime(500)
  }
}

test("asks once for each site, also after a restart", async () => {
  await click("https://a.example/1", "https://a.example/2")
  expect(ask.mock.calls).toEqual([["https://a.example/1", "https://a.example"]])
  await click("https://a.example/3")
  expect(ask).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledTimes(3)

  const others = [
    "http://a.example/",
    "https://a.example:1/",
    "https://b.a.example/",
  ]
  await click(...others)
  expect(ask).toHaveBeenCalledTimes(4)
})

test("a no opens nothing, and it asks again", async () => {
  ask.mockResolvedValue(false)
  await click("https://a.example/", "https://a.example/")
  expect(ask).toHaveBeenCalledTimes(2)
  expect(open).not.toHaveBeenCalled()
  await expect(readFile(file)).rejects.toThrow("ENOENT")
})

test("drops links while it asks, and the second of a double click", async () => {
  const { openLink } = create()
  let answer!: (isYes: boolean) => void
  ask.mockReturnValue(new Promise((done) => (answer = done)))
  const first = openLink("https://a.example/")
  await openLink("https://b.example/")
  await openLink("mailto:a@example.com")
  expect(open).not.toHaveBeenCalled()
  answer(true)
  await first
  await openLink("https://a.example/")
  expect(ask).toHaveBeenCalledTimes(1)
  expect(open.mock.calls).toEqual([["https://a.example/"]])
})

test("opens a mail without asking, and nothing that is refused", async () => {
  await click("mailto:a@example.com", "file:///etc/passwd")
  expect(ask).not.toHaveBeenCalled()
  expect(open.mock.calls).toEqual([["mailto:a@example.com"]])
})

test("says why nothing opens", async () => {
  open.mockRejectedValueOnce(new Error("No browser"))
  const long = `https://a.example/${"a".repeat(2000)}`
  await click("file:///etc/passwd", long, "https://a.example/")
  expect(refused.mock.calls).toEqual([
    [{ reason: "kind", address: "file:///etc/passwd" }],
    [{ reason: "too-long", address: long.slice(0, 100) }],
    [{ reason: "failed", address: "https://a.example/" }],
  ])
})

test("forgets a site, also after a restart", async () => {
  await click("https://b.example/", "https://a.example/")
  const links = create()
  expect(links.sites()).toEqual(["https://a.example", "https://b.example"])
  links.forget("https://a.example")
  expect(create().sites()).toEqual(["https://b.example"])
  await click("https://a.example/")
  expect(ask).toHaveBeenCalledTimes(3)
})

test("goes on when the file is damaged or opening fails", async () => {
  await writeFile(file, "{")
  open.mockRejectedValueOnce(new Error("No browser"))
  await click("https://a.example/", "https://a.example/")
  expect(ask).toHaveBeenCalledTimes(1)
  expect(open).toHaveBeenCalledTimes(2)
})
