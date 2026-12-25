import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"

import type { ProjectPath } from "@unitex/project-model"
import { expect, test } from "vitest"

import type { Conflict } from "../src/index.ts"
import { hashOf } from "../src/files.ts"
import { listing, makeDisk, openFolder, project, report } from "./setup.ts"

/** Set it to try thousands, or one that failed. */
const [first, last] = (process.env.UNITEX_FOLDER_SEEDS ?? "1-8")
  .split("-")
  .map(Number) as [number, number]

/** Repeats itself for the same seed. */
function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32
  }
  const below = (limit: number) => Math.floor(next() * limit)
  return { below, pick: <T>(list: readonly T[]) => list[below(list.length)]! }
}

// Files and folders that get in each other's way.
const paths = ["a", "a/b", "a/b/c", "main.tex", "f/x.tex", "f/y.tex", "f/g/z"]

/** Whether the project can have this path beside the others. */
const fits = (path: string, files: Iterable<string>) =>
  Array.from(files).every(
    (other) => !other.startsWith(`${path}/`) && !path.startsWith(`${other}/`)
  )

test.each(Array.from({ length: last - first + 1 }, (_, i) => first + i))(
  "no change from outside is lost, and the rest is the project (%i)",
  async (seed) => {
    const random = randomFrom(seed)
    const disk = makeDisk()
    let folder = await openFolder(disk)
    const at = (name: string) => path.join(disk.folder, name)
    const files: Record<string, string> = {}
    /** What someone did: a content, or null for a file they deleted. */
    const theirs = new Map<string, string | null>()
    /** Files that the app has written. Only then is a missing one a change. */
    const ours = new Set<string>()
    // A file can be where the path has a folder, and that throws.
    const isFile = (name: string) => listing(disk.folder).includes(name)
    let conflicts: Conflict[] = []

    for (let step = 0; step < 60; step++) {
      const name = random.pick(paths)
      switch (random.below(9)) {
        case 0:
        case 1:
        case 2:
          if (fits(name, Object.keys(files))) files[name] = `app ${step}`
          break
        case 3:
          delete files[name]
          break
        case 4: {
          // Overwrites or makes a file, sometimes by way of a rename.
          const parent = path.dirname(at(name))
          const free = !existsSync(at(name)) && existsSync(parent)
          if (!isFile(name) && !(free && lstatSync(parent).isDirectory())) break
          const target = random.below(2) ? at(name) : at("saving")
          writeFileSync(target, `them ${step}`)
          if (target !== at(name)) renameSync(target, at(name))
          theirs.set(name, `them ${step}`)
          break
        }
        case 5:
          if (!isFile(name)) break
          rmSync(at(name))
          if (ours.has(name)) theirs.set(name, null)
          else theirs.delete(name)
          break
        case 6:
          if (existsSync(at("f")) || theirs.has("f/mine")) break
          mkdirSync(at("f"))
          writeFileSync(at("f/mine"), "")
          theirs.set("f/mine", "")
          break
        case 7:
          for (const { path, found, kind } of conflicts) {
            if (kind === "blocked" || random.below(2)) continue
            await folder.settle(path as ProjectPath, found)
            // The file can have changed again since the conflict was reported.
            const now = isFile(path) ? hashOf(readFileSync(at(path))) : null
            if (now === found) theirs.delete(path)
            if (found) ours.add(path)
            else ours.delete(path)
          }
          conflicts = []
          break
        case 8:
          await folder.close()
          folder = await openFolder(disk)
          break
      }
      if (random.below(2)) continue

      // Settling was for the version seen then, so look before the next change.
      const result = await report(folder.write(project(files)))
      conflicts = result.conflicts
      expect(result.failed).toEqual([])
      // `write` only looks at files that change in the project.
      const checked = await folder.check()
      if (!checked.ok) throw new Error(checked.problem)
      const open = new Set<string>()
      for (const { path } of [...conflicts, ...checked.conflicts])
        open.add(path)
      for (const [name, content] of theirs) {
        // The project wants the same, or no such file either.
        if (content === (files[name] ?? null)) theirs.delete(name)
        else if (content === null) expect(isFile(name)).toBe(false)
        else expect(readFileSync(at(name), "utf8")).toBe(content)
      }
      for (const [name, content] of Object.entries(files)) {
        if (open.has(name)) continue
        ours.add(name)
        expect(readFileSync(at(name), "utf8")).toBe(content)
      }
      for (const name of ours) {
        if (!(name in files) && !open.has(name)) ours.delete(name)
      }
      const known = new Set([...Object.keys(files), ...theirs.keys(), ...open])
      const extra = listing(disk.folder).filter(
        (name) => !name.endsWith("/") && !known.has(name)
      )
      expect(extra).toEqual([])
    }
  }
)
