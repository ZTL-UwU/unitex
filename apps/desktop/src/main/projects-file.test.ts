import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { projectIdSchema } from "@unitex/project-model"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { StorageRequest } from "../messages.ts"
import { projectsFile } from "./projects-file.ts"
import { sqlite } from "./sqlite.ts"

let kill = () => {}
// The worker is a bundle that only a build makes. This one answers the same.
vi.mock("./storage.ts", () => ({
  storageWorker(folder: string) {
    const db = sqlite(join(folder, "projects.sqlite"))
    let isDead = false
    kill = () => {
      isDead = true
      db.close()
    }
    return {
      hasDied: () => isDead,
      ask: async (request: StorageRequest) => db.request(request),
      close: async () => db.close(),
    }
  },
}))

let folder: string
let file: string
const show = vi.fn<(file: string) => void>()
const askToSetAside = vi.fn<() => Promise<boolean>>()
const open = () => projectsFile({ folder, show, askToSetAside })
const list = { op: "projects" } as const

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  show.mockReset()
  askToSetAside.mockReset().mockResolvedValue(true)
  folder = mkdtempSync(join(tmpdir(), "unitex-projects-"))
  file = join(folder, "projects.sqlite")
})
afterEach(() => rmSync(folder, { recursive: true }))

test("puts a damaged file aside, only after a yes, and starts without projects", async () => {
  writeFileSync(file, "damaged")
  writeFileSync(`${file}-wal`, "the latest edits")
  const projects = open()
  expect(await projects.ask(list)).toEqual({ error: "damaged" })

  askToSetAside.mockResolvedValueOnce(false)
  expect(await projects.repair("setAside")).toBe(false)
  expect(await projects.ask(list)).toEqual({ error: "damaged" })

  expect(await projects.repair("setAside")).toBe(true)
  expect(await projects.ask(list)).toEqual({ value: [] })
  await projects.close()
  const kept = readdirSync(folder).filter((name) => name.includes("damaged"))
  const log = kept.find((name) => name.endsWith(".sqlite-wal"))!
  expect(readFileSync(join(folder, log), "utf8")).toBe("the latest edits")
  const main = readFileSync(join(folder, log.replace("-wal", "")), "utf8")
  expect(main).toBe("damaged")
})

test("never puts a file aside that a newer app wrote, or that works", async () => {
  {
    using db = new DatabaseSync(file)
    db.exec("PRAGMA user_version=99")
  }
  const newer = open()
  expect(await newer.ask(list)).toEqual({ error: "newer" })
  expect(await newer.repair("setAside")).toBe(false)
  await newer.close()
  rmSync(file)

  const projects = open()
  expect(await projects.repair("setAside")).toBe(true)
  await projects.close()
  expect(askToSetAside).not.toHaveBeenCalled()
})

test("reads the file again, and shows it", async () => {
  writeFileSync(file, "damaged")
  const projects = open()
  await projects.ask(list)
  rmSync(file)
  expect(await projects.repair("reopen")).toBe(true)
  expect(await projects.ask(list)).toEqual({ value: [] })
  expect(await projects.repair("show")).toBe(false)
  expect(show).toHaveBeenCalledWith(file)
  await projects.close()
})

test("goes on with the same file after its worker died", async () => {
  const projects = open()
  const record = {
    id: projectIdSchema.parse(crypto.randomUUID()),
    name: "Paper",
    createdAt: 1,
    updatedAt: 1,
  }
  await projects.ask({ op: "putProject", record })
  kill()
  expect(await projects.ask(list)).toEqual({ value: [record] })
  await projects.close()
})
