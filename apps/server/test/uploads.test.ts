import { randomUUID } from "node:crypto"

import {
  hashContent,
  type ProjectId,
  type VersionId,
} from "@unitex/project-model"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, test } from "vitest"

import { project, projectFile, projectVersion } from "../src/schema.ts"
import { deleteUnfinished, MAX_VERSIONS } from "../src/uploads.ts"
import { startServer, type Person, type TestServer } from "./server.ts"
import { firstContent } from "./sync-client.ts"

let server: TestServer
let ann: Person
beforeAll(async () => {
  server = await startServer()
  ann = await server.person("ann")
})
afterAll(() => server.close())

const upload = async (isUpload = true) => {
  const { id } = await ann.client.createProject({
    body: { name: "Paper", isUpload },
  })
  return { project: id }
}
const listed = async () =>
  (await ann.client.listProjects()).map(({ id }) => id as string)

const state = new TextEncoder().encode("the state of a version")
async function version(params: { project: string }, createdAt = 1) {
  const hash = await hashContent(state)
  await ann.client.uploadFile({
    params: { ...params, hash },
    body: state,
  })
  return {
    id: randomUUID() as VersionId,
    name: "Draft",
    createdAt,
    state: hash,
  }
}

test("an upload is in the list once its text is there", async () => {
  const params = await upload()
  expect(await listed()).not.toContain(params.project)
  // Whoever uploads it goes on.
  expect(await ann.client.getProject({ params })).toMatchObject({
    name: "Paper",
  })
  await ann.client.fillProject({ params, body: firstContent() })
  expect(await listed()).toContain(params.project)

  // One that says nothing about it is there at once, as before.
  const other = await upload(false)
  expect(await listed()).toContain(other.project)
})

test("versions come before the text, and nobody adds one later", async () => {
  const params = await upload()
  const old = await version(params, 1)
  const recent = await version(params, 2)
  for (const { id, ...body } of [old, recent, old]) {
    await ann.client.addVersion({ params: { ...params, version: id }, body })
  }
  expect(await ann.client.listVersions({ params })).toEqual([recent, old])

  const { id, ...body } = await version(params)
  const missing = await hashContent(new Uint8Array([1]))
  await expect(
    ann.client.addVersion({
      params: { ...params, version: id },
      body: { ...body, state: missing },
    })
  ).rejects.toMatchObject({ code: "invalid-request" })

  await ann.client.fillProject({ params, body: firstContent() })
  await expect(
    ann.client.addVersion({ params: { ...params, version: id }, body })
  ).rejects.toMatchObject({ code: "already-filled" })
  expect(await ann.client.listVersions({ params })).toHaveLength(2)

  // They go with the project.
  await ann.client.deleteProject({ params })
  for (const table of [projectVersion, projectFile]) {
    const isLeft = eq(table.projectId, params.project)
    expect(await server.db.$count(table, isLeft)).toBe(0)
  }
})

test("takes any date that Postgres takes, and not endlessly many versions", async () => {
  const params = await upload()
  const last = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
  const { id, ...body } = await version(params, last)
  const add = (createdAt: number, version = id) =>
    ann.client.addVersion({
      params: { ...params, version },
      body: { ...body, createdAt },
    })
  await add(last)
  expect((await ann.client.listVersions({ params }))[0]!.createdAt).toBe(last)
  await expect(add(last + 1)).rejects.toMatchObject({ code: "invalid-request" })

  await server.db.insert(projectVersion).values(
    Array.from({ length: MAX_VERSIONS - 1 }, () => ({
      projectId: params.project as ProjectId,
      id: randomUUID(),
      name: null,
      createdAt: new Date(),
      state: body.state,
    }))
  )
  await expect(add(1, randomUUID() as VersionId)).rejects.toMatchObject({
    code: "too-large",
  })
})

test("the clean-up deletes old uploads that broke off, and nothing else", async () => {
  const brokenOff = await upload()
  await version(brokenOff)
  const recent = await upload()
  const done = await upload()
  await ann.client.fillProject({ params: done, body: firstContent() })
  const empty = await upload(false)
  const old = new Date(Date.now() - 60_000)
  for (const { project: id } of [brokenOff, done, empty]) {
    await server.db
      .update(project)
      .set({ createdAt: old })
      .where(eq(project.id, id))
  }

  expect(await deleteUnfinished(server.db, Date.now() - 30_000)).toBe(1)

  const isThere = ({ project }: { project: string }) =>
    ann.client.getProject({ params: { project } }).then(
      () => true,
      () => false
    )
  expect(await isThere(brokenOff)).toBe(false)
  for (const other of [recent, done, empty]) {
    expect(await isThere(other)).toBe(true)
  }
  // What was still on its way finds nothing.
  await expect(
    ann.client.fillProject({ params: brokenOff, body: firstContent() })
  ).rejects.toMatchObject({ code: "not-found" })
})
