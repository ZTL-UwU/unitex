import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  projectPath,
  type FileContent,
  type ProjectPath,
} from "@unitex/project-model"
import { afterEach, beforeEach, expect, test } from "vitest"

import { buildFiles } from "./build-files.ts"

let folder: string
let root: string
beforeEach(() => {
  folder = mkdtempSync(join(realpathSync(tmpdir()), "unitex-build-"))
  root = join(folder, "project", "files")
})
afterEach(() => rmSync(folder, { recursive: true }))

const files = (files: Record<string, string>) =>
  new Map<ProjectPath, FileContent>(
    Object.entries(files).map(([path, text]) => [
      projectPath(path),
      { kind: "text", text },
    ])
  )
const read = (path: string) => readFileSync(join(root, path), "utf8")

test("holds exactly the files, whatever was there before", async () => {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, "old.aux"), "x")
  const build = buildFiles(root)
  await build.write(files({ "a.tex": "1", "b/c.tex": "2" }))
  expect(readdirSync(root).sort()).toEqual(["a.tex", "b"])
  await build.write(files({ "a.tex": "3" }))
  expect(read("a.tex")).toBe("3")
  expect(existsSync(join(root, "b/c.tex"))).toBe(false)
})

test("a build cannot change what the next one reads", async () => {
  const build = buildFiles(root)
  const content = files({ "a.tex": "1", "b.tex": "2" })
  await build.write(content)
  writeFileSync(join(root, "a.tex"), "changed by a build")
  rmSync(join(root, "b.tex"))
  mkdirSync(join(root, "b.tex"))
  writeFileSync(join(root, "b.tex", "x"), "in the way")
  await build.write(content)
  expect([read("a.tex"), read("b.tex")]).toEqual(["1", "2"])
  // Also for a file that is new.
  writeFileSync(join(root, "c.tex"), "written by a build")
  await build.write(new Map([...content, ...files({ "c.tex": "3" })]))
  expect(read("c.tex")).toBe("3")
})

test("leaves out files that run by themselves, and says so", async () => {
  const build = buildFiles(root)
  await build.write(files({ "a.tex": "1", ".envrc": "x" }))
  expect(existsSync(join(root, ".envrc"))).toBe(false)
  expect(build.skipped).toMatchObject([{ path: ".envrc" }])
})
