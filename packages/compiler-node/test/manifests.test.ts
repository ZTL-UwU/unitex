import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

import { readManifests } from "@unitex/compiler-node"

import { latexmk, temporaryFolder, typstCli } from "./harness.ts"

test("reads good manifests and says what is wrong with the others", async () => {
  const folder = temporaryFolder()
  const write = (name: string, content: string) =>
    writeFileSync(join(folder, name), content)
  write("a.json", JSON.stringify(latexmk))
  write("b.json", JSON.stringify(typstCli))
  write("c.json", JSON.stringify(typstCli))
  write("d.json", "{")
  write("e.json", JSON.stringify({ ...typstCli, build: ["{main}", "{out}"] }))
  write("f.json", " ".repeat(100_000))
  write("notes.txt", "x")
  mkdirSync(join(folder, "g.json"))

  const { manifests, problems } = await readManifests(folder)
  expect(manifests).toEqual([latexmk, typstCli])
  expect(problems.map(({ file }) => file)).toEqual([
    ...["c.json", "d.json", "e.json", "f.json", "g.json"],
  ])
  expect(problems[0]!.reason).toContain('"typst"')
  expect(problems[2]!.reason).toBe("build.0: {main} cannot be used here")
})

test("no folder is no problem, but a relative one is", async () => {
  const folder = join(temporaryFolder(), "none")
  expect(await readManifests(folder)).toEqual({ manifests: [], problems: [] })
  await expect(readManifests("toolchains")).rejects.toThrow("absolute")
})
