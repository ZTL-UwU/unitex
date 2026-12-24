import { expect, test } from "vitest"
import * as Y from "yjs"

import {
  Project,
  restoreVersion,
  saveVersion,
  type ProjectId,
  type VersionId,
} from "../src/index.ts"
import { MemoryDocumentStore } from "../src/memory.ts"
import {
  copyDoc,
  hash,
  id,
  idOf,
  plainView,
  projectWith,
  sync,
  typst,
} from "./helpers.ts"

const projectId = id("0") as string as ProjectId

test("a restored version is an edit that others get and can go on from", async () => {
  const store = new MemoryDocumentStore()
  const a = projectWith(
    { path: "text.tex", text: "one 👩 two" },
    { path: "pic.png", blob: { hash: hash("a"), size: 1 } },
    "gone/away.tex",
    "kept.tex"
  )
  const saved = plainView(a)
  const named = await saveVersion(store, projectId, a, "Submitted")
  const automatic = await saveVersion(store, projectId, a)
  expect(await store.listVersions(projectId)).toEqual(
    expect.arrayContaining([named, automatic])
  )
  expect([named.name, automatic.name]).toEqual(["Submitted", null])

  const text = idOf(a, "text.tex")
  a.replaceContent(text, "one 👨 two three")
  a.replaceContent(idOf(a, "pic.png"), { hash: hash("b"), size: 2 })
  a.renameFile(text, "gone/text.tex")
  a.renameFile(idOf(a, "kept.tex"), "text.tex")
  a.deleteFile(idOf(a, "gone/away.tex"))
  a.addFiles([{ path: "new.tex", text: "" }])
  a.setMain(text)
  a.setTarget(typst)
  a.doc.getMap("files").set("bad", 1)

  const b = new Project(copyDoc(a.doc))
  const file = b.file(text)!
  const updates: Uint8Array[] = []
  a.doc.on("update", (update: Uint8Array) => updates.push(update))
  expect(await restoreVersion(store, projectId, a, named.id)).toEqual({
    ok: true,
  })
  expect(plainView(a)).toEqual(saved)
  expect(updates).toHaveLength(1)

  // Someone was typing in a file that both have.
  if (file.kind === "text") file.text.insert(0, "B: ")
  sync(a.doc, b.doc)
  expect(plainView(b)).toEqual(plainView(a))
  expect(a.textOf(text)).toBe("B: one 👩 two")
  // The editor's binding still holds the right text.
  // Not `toEqual`, which would walk through the whole document.
  const now = b.file(text)!
  expect(
    now.kind === "text" && file.kind === "text" && now.text === file.text
  ).toBe(true)

  b.renameFile(text, "again.tex")
  sync(a.doc, b.doc)
  expect(a.file(text)!.path).toBe("again.tex")
  expect(await restoreVersion(store, projectId, a, named.id)).toEqual({
    ok: true,
  })
  expect(plainView(a)).toEqual(saved)
})

test("two people restoring one version do not double its files", async () => {
  const store = new MemoryDocumentStore()
  const a = projectWith("x.tex")
  const saved = plainView(a)
  const version = await saveVersion(store, projectId, a)
  a.deleteFile(idOf(a, "x.tex"))
  const b = new Project(copyDoc(a.doc))
  await restoreVersion(store, projectId, a, version.id)
  await restoreVersion(store, projectId, b, version.id)
  sync(a.doc, b.doc)
  expect(plainView(a)).toEqual(saved)
  expect(plainView(b)).toEqual(saved)
})

test("restoring keeps a clash as it was", async () => {
  const store = new MemoryDocumentStore()
  const a = projectWith()
  const b = new Project(copyDoc(a.doc))
  a.addFiles([{ path: "x", text: "a" }])
  b.addFiles([{ path: "x", text: "b" }])
  sync(a.doc, b.doc)
  const saved = plainView(a)
  const version = await saveVersion(store, projectId, a)
  for (const file of a.view.files) a.deleteFile(file.id)
  await restoreVersion(store, projectId, a, version.id)
  expect(plainView(a)).toEqual(saved)
})

test("a version with a broken target or main file leaves ours", async () => {
  const store = new MemoryDocumentStore()
  const project = projectWith()
  const { doc } = project
  const broken = new Project(copyDoc(doc))
  broken.doc.getMap("meta").set("target", "x")
  broken.doc.getMap("meta").set("main", 5)
  const version = await saveVersion(store, projectId, broken)
  const before = plainView(project)
  await restoreVersion(store, projectId, project, version.id)
  expect(plainView(project)).toEqual(before)
})

test("versions that cannot be restored change nothing", async () => {
  const store = new MemoryDocumentStore()
  const project = projectWith()
  const before = plainView(project)
  const restore = (version: string) =>
    restoreVersion(store, projectId, project, version as VersionId)

  expect(await restore(id("1"))).toMatchObject({
    problem: { type: "no-version" },
  })
  const later = projectWith()
  later.doc.getMap("meta").set("schemaVersion", 9)
  for (const [name, state, type] of [
    ["2", Y.encodeStateAsUpdate(later.doc), "newer-schema"],
    ["3", new Uint8Array([1, 2, 3]), "damaged"],
    ["4", Y.encodeStateAsUpdate(new Y.Doc()), "no-meta"],
  ] as const) {
    const version = { id: id(name) as string as VersionId, createdAt: 0, name }
    await store.saveVersion(projectId, version, state)
    expect(await restore(version.id)).toMatchObject({ problem: { type } })
  }
  expect(plainView(project)).toEqual(before)
})
