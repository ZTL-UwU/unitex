import { hashContent } from "@unitex/project-model"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, test } from "vitest"

import { project, projectFile } from "../src/schema.ts"
import { deleteUnfinished } from "../src/uploads.ts"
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

const content = new TextEncoder().encode("a figure")
async function addFile(params: { project: string }) {
  const hash = await hashContent(content)
  await ann.client.uploadFile({ params: { ...params, hash }, body: content })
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

test("the files of an upload go with it", async () => {
  const params = await upload()
  await addFile(params)
  const isOfProject = eq(projectFile.projectId, params.project)
  expect(await server.db.$count(projectFile, isOfProject)).toBe(1)
  await ann.client.deleteProject({ params })
  expect(await server.db.$count(projectFile, isOfProject)).toBe(0)
})

test("the clean-up deletes old uploads that broke off, and nothing else", async () => {
  const brokenOff = await upload()
  await addFile(brokenOff)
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
