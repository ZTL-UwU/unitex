import {
  hashContent,
  type ProjectId,
  type VersionId,
} from "@unitex/project-model"
import { createMemoryStorage } from "@unitex/project-model/memory"
import { afterEach, expect, test, vi } from "vitest"

import {
  deleteDatabase,
  migrateLocalProjects,
  openCopyStorage,
  openIndexedDbStorage,
} from "../src/indexeddb.ts"
import { documentOf } from "../src/projects.ts"
import type { MigrationTarget } from "../src/migrate-local.ts"

const name = "migration-" + crypto.randomUUID()
const id = crypto.randomUUID() as ProjectId
const record = { id, name: "notes", createdAt: 1, updatedAt: 2 }
const version = {
  id: crypto.randomUUID() as VersionId,
  name: null,
  createdAt: 2,
}
const file = Uint8Array.of(0, 255)
const hash = await hashContent(file)
function document(binary = false) {
  return documentOf({
    target: { language: "typst", version: "0.15.1" },
    main: "main.typ",
    files: [
      { path: "main.typ", text: "Hello" },
      ...(binary
        ? [{ path: "figure.bin", blob: { hash, size: file.length } }]
        : []),
    ],
  })
}
const bytes = document()
const saved = document(true)
afterEach(async () => deleteDatabase(name))

function destination(): MigrationTarget {
  const storage = createMemoryStorage()
  return {
    ...storage,
    async importProject(project, updates, versions, states) {
      if (await storage.projects.get(project.id)) return false
      for (const update of updates)
        await storage.documents.append(project.id, update)
      for (const [i, v] of versions.entries())
        await storage.documents.saveVersion(project.id, v, states[i]!)
      await storage.projects.put(project)
      return true
    },
  }
}

test("a restart verifies the committed import before removing anything", async () => {
  const old = openIndexedDbStorage(name)
  await old.projects.put(record)
  await old.documents.append(id, bytes)
  await old.documents.saveVersion(id, version, saved)
  await old.blobs.put(file)
  const target = destination()
  const read = target.documents.loadVersion.bind(target.documents)
  target.documents.loadVersion = async () => Uint8Array.of(1)
  expect(await migrateLocalProjects(target, name)).toBe(false)
  expect(await old.projects.get(id)).toEqual(record)
  expect(await old.blobs.get(hash)).toEqual(file)
  expect(await old.documents.loadVersion(id, version.id)).toEqual(saved)
  target.documents.loadVersion = read
  expect(await migrateLocalProjects(target, name)).toBe(true)
  expect(await target.projects.list()).toEqual([record])
  expect((await target.documents.load(id)).updates).toEqual([bytes])
  expect(await target.documents.loadVersion(id, version.id)).toEqual(saved)
  expect(await target.blobs.get(hash)).toEqual(file)
  expect(await old.projects.list()).toEqual([])
  expect((await old.documents.load(id)).updates).toEqual([])
  expect(await old.documents.listVersions(id)).toEqual([])
  expect(await old.blobs.get(hash)).toBeNull()
})

test("a newer destination survives and keeps the conflicting original", async () => {
  const old = openIndexedDbStorage(name)
  await old.projects.put(record)
  const target = destination()
  await old.documents.append(id, bytes)
  const newer = { ...record, updatedAt: 3 }
  await target.projects.put(newer)
  expect(await migrateLocalProjects(target, name)).toBe(false)
  expect(await target.projects.get(id)).toEqual(newer)
  expect(await old.projects.get(id)).toEqual(record)
})

test("refuses even an explicitly named server copy with unsent changes", async () => {
  const old = openCopyStorage(name)
  await old.projects.put(record)
  await old.documents.append(id, bytes)
  const target = destination()
  await expect(migrateLocalProjects(target, name)).rejects.toThrow("Not local")
  expect(await target.projects.list()).toEqual([])
  expect((await old.documents.load(id)).updates).toEqual([bytes])
})

test("keeps damaged, missing-file and oversized projects apart from verified ones", async () => {
  const old = openIndexedDbStorage(name)
  const target = destination()
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  const bad = crypto.randomUUID() as ProjectId
  const missing = crypto.randomUUID() as ProjectId
  const large = crypto.randomUUID() as ProjectId
  for (const project of [id, bad, missing, large]) {
    await old.projects.put({ ...record, id: project })
    await old.documents.append(
      project,
      project === bad ? file : project === missing ? saved : bytes
    )
  }
  const copy = target.importProject
  target.importProject = async (...args) => {
    if (args[0].id === large) throw new Error("limit")
    return copy(...args)
  }
  expect(await migrateLocalProjects(target, name)).toBe(false)
  expect(await target.projects.list()).toEqual([record])
  expect(await old.projects.get(id)).toBeNull()
  for (const project of [bad, missing, large]) {
    expect(await old.projects.get(project)).not.toBeNull()
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      project,
      expect.any(String)
    )
  }
  warn.mockRestore()
  await target.projects.delete(id)
  await target.documents.delete(id)
  await old.documents.delete(bad)
  await old.documents.append(bad, bytes)
  await old.blobs.put(file)
  target.importProject = copy
  expect(await migrateLocalProjects(target, name)).toBe(true)
  expect(await target.projects.get(id)).toBeNull()
  expect(await target.projects.list()).toHaveLength(3)
  expect(await old.projects.list()).toEqual([])
})

test("storage errors abort cleanup and propagate", async () => {
  const old = openIndexedDbStorage(name)
  await old.projects.put(record)
  await old.documents.append(id, bytes)
  for (const reason of ["newer", "damaged", "full"]) {
    const target = destination()
    target.importProject = async () => {
      throw new Error(reason)
    }
    await expect(migrateLocalProjects(target, name)).rejects.toThrow(reason)
    expect(await old.projects.get(id)).toEqual(record)
  }
})
