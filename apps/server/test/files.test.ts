import { hashContent, type ContentHash } from "@unitex/project-model"
import { MAX_FILE_BYTES } from "@unitex/server-api"
import { afterAll, beforeAll, expect, test, vi } from "vitest"

import { startServer, type Person, type TestServer } from "./server.ts"

let server: TestServer
let ann: Person
let eve: Person
const secret = new TextEncoder().encode("an unpublished figure")
let hash: ContentHash
beforeAll(async () => {
  server = await startServer()
  ann = await server.person("ann")
  eve = await server.person("eve")
  hash = await hashContent(secret)
})
afterAll(() => server.close())

const newProject = async ({ client }: Person) => {
  const { id } = await client.createProject({ body: { name: "Paper" } })
  return { project: id }
}

test("knowing a hash does not give the file to another project", async () => {
  const annsProject = await newProject(ann)
  await ann.client.uploadFile({
    params: { ...annsProject, hash },
    body: secret,
  })
  expect(await server.filesOf(annsProject.project).has(hash)).toBe(true)

  const params = { ...(await newProject(eve)), hash }
  const has = async () =>
    !(await eve.client.findMissingFiles({ params, body: { hashes: [hash] } }))
      .missing.length
  // The answer must not say either that someone has it.
  expect(await has()).toBe(false)
  await expect(eve.client.downloadFile({ params })).rejects.toMatchObject({
    code: "not-found",
  })
  await expect(
    eve.client.uploadFile({ params, body: new Uint8Array() })
  ).rejects.toMatchObject({ code: "hash-mismatch" })
  expect(await has()).toBe(false)

  await eve.client.uploadFile({ params, body: secret })
  expect(await has()).toBe(true)
  expect(await eve.client.downloadFile({ params })).toEqual(secret)
})

test("a file can never run as a page of ours", async () => {
  const params = await newProject(ann)
  const page = new TextEncoder().encode(
    "<!doctype html><script>alert(1)</script>"
  )
  const hash = await hashContent(page)
  await ann.client.uploadFile({ params: { ...params, hash }, body: page })
  const { headers } = await ann.fetch(
    `/api/v1/projects/${params.project}/files/${hash}`
  )
  expect(headers.get("content-type")).toBe("application/octet-stream")
  expect(headers.get("content-disposition")).toBe("attachment")
  expect(headers.get("x-content-type-options")).toBe("nosniff")
  expect(headers.get("content-security-policy")).toMatch(
    /^default-src 'none'.*sandbox/
  )
  expect(headers.get("cache-control")).toBe("no-store")
})

test("a download says its size, and a damaged file never arrives", async () => {
  const params = await newProject(ann)
  const content = new TextEncoder().encode("a figure that will be damaged")
  const hash = await hashContent(content)
  await ann.client.uploadFile({ params: { ...params, hash }, body: content })
  const path = `/api/v1/projects/${params.project}/files/${hash}`
  const whole = await ann.fetch(path)
  expect(whole.headers.get("content-length")).toBe(String(content.length))
  expect(new Uint8Array(await whole.arrayBuffer())).toEqual(content)

  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  server.filesOf(params.project).stored.get(hash)!.bytes[0]! ^= 1
  const damaged = await ann.fetch(path)
  await expect(damaged.arrayBuffer()).rejects.toThrow()
  expect(log).toHaveBeenCalledTimes(1)
  log.mockRestore()
})

test("a download is read only as it is taken, and ends with its reader", async () => {
  const params = await newProject(ann)
  await ann.client.uploadFile({ params: { ...params, hash }, body: secret })
  const path = `/api/v1/projects/${params.project}/files/${hash}`
  let parts = 0
  const cancelled = vi.fn()
  const read = vi
    .spyOn(server.filesOf(params.project), "read")
    .mockImplementation(
      async () =>
        new ReadableStream(
          {
            pull(controller) {
              parts++
              controller.enqueue(new Uint8Array(1))
            },
            cancel: cancelled,
          },
          { highWaterMark: 0 }
        )
    )
  const reader = (await ann.fetch(path)).body!.getReader()
  await reader.read()
  // The first part only goes out once there is a second.
  expect(parts).toBeLessThanOrEqual(3)
  await reader.cancel()
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1))

  const { body } = await ann.fetch(path, { method: "HEAD" })
  expect(body).toBeNull()
  expect(cancelled).toHaveBeenCalledTimes(2)
  read.mockRestore()
})

/** Sends a body bit by bit, without saying how long it is. */
const stream = (chunks: Iterator<Uint8Array>, done?: () => Promise<unknown>) =>
  new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value } = chunks.next()
      if (value) return controller.enqueue(value)
      await done?.()
      controller.close()
    },
  })

test("an upload over the limit stops while it is read", async () => {
  const { project } = await newProject(ann)
  let sent = 0
  const endless = {
    next: () => {
      sent += 1024 * 1024
      return { value: new Uint8Array(1024 * 1024), done: false as const }
    },
  }
  const response = await ann.fetch(
    `/api/v1/projects/${project}/files/${hash}`,
    {
      method: "PUT",
      body: stream(endless),
      duplex: "half",
    } as RequestInit
  )
  expect(response.status).toBe(413)
  expect(sent).toBeLessThan(MAX_FILE_BYTES + 5 * 1024 * 1024)
})

test("someone removed during an upload does not finish it", async () => {
  const { project } = await newProject(ann)
  await server.addMember(project, eve, "editor")
  const response = await eve.fetch(
    `/api/v1/projects/${project}/files/${hash}`,
    {
      method: "PUT",
      body: stream([secret].values(), () =>
        ann.client.removeMember({ params: { project, user: eve.id } })
      ),
      duplex: "half",
    } as RequestInit
  )
  expect(response.status).toBe(404)
  const { missing } = await ann.client.findMissingFiles({
    params: { project },
    body: { hashes: [hash] },
  })
  expect(missing).toEqual([hash])
})

test("a project deleted during an upload is gone, and no mistake", async () => {
  const params = await newProject(ann)
  const blobs = server.filesOf(params.project)
  const put = blobs.put.bind(blobs)
  const spy = vi.spyOn(blobs, "put").mockImplementationOnce(async (bytes) => {
    await ann.client.deleteProject({ params })
    return put(bytes)
  })
  await expect(
    ann.client.uploadFile({ params: { ...params, hash }, body: secret })
  ).rejects.toMatchObject({ code: "not-found" })
  spy.mockRestore()
})

test("only some uploads at once, for each account and for all", async () => {
  const log = vi.spyOn(console, "error")
  /** An upload that waits, and what ends it. */
  const start = async (person: Person, project: string) => {
    let body!: ReadableStreamDefaultController<Uint8Array>
    let isReading!: (refused: null) => void
    const reading = new Promise<null>((resolve) => (isReading = resolve))
    const response = person.fetch(`/api/v1/projects/${project}/files/${hash}`, {
      method: "PUT",
      body: new ReadableStream(
        {
          start: (controller) => void (body = controller),
          pull: () => isReading(null),
        },
        { highWaterMark: 0 }
      ),
      duplex: "half",
    } as RequestInit)
    // One that is refused answers without reading it.
    const refused = await Promise.race([response, reading])
    return { body, response, refused }
  }
  const people: Person[] = []
  for (let i = 0; i < 5; i++) people.push(await server.person("sender"))
  const projects: string[] = []
  for (const person of people) projects.push((await newProject(person)).project)

  const running = []
  for (const i of [0, 0, 1, 1, 2, 2, 3, 3]) {
    const upload = await start(people[i]!, projects[i]!)
    expect(upload.refused).toBeNull()
    running.push(upload)
    // The third of one account.
    if (running.length === 2) {
      const { refused } = await start(people[0]!, projects[0]!)
      expect(refused!.status).toBe(429)
      expect(Number(refused!.headers.get("retry-after"))).toBeGreaterThan(0)
    }
  }
  expect((await start(people[4]!, projects[4]!)).refused!.status).toBe(429)

  // Every way to end makes room: complete, wrong, and the client leaving.
  const [done, wrong, ...left] = running
  done!.body.enqueue(secret)
  done!.body.close()
  expect((await done!.response).status).toBe(204)
  wrong!.body.close()
  expect((await wrong!.response).status).toBe(400)
  for (const { body, response } of left) {
    body.error(new Error("aborted"))
    await response
  }
  await Promise.all(
    [0, 0, 1, 1, 2, 2, 3, 3].map((i) =>
      people[i]!.client.uploadFile({
        params: { project: projects[i]!, hash },
        body: secret,
      })
    )
  )
  // Nor is a client that leaves a mistake of ours.
  expect(log).not.toHaveBeenCalled()
  log.mockRestore()
})
