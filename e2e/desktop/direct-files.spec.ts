import { choose, waitForEditor } from "../app/app.ts"
import { openBucket, settingsOf } from "../server/bucket.ts"
import { startUnitexServer } from "../server/server.ts"
import { answerDialogs, expect, test } from "./desktop.ts"
import { button, field, hostOf, join } from "./servers.ts"

test("exchanges files with the bucket of a server that the person trusts", async ({
  start,
}, { parallelIndex }) => {
  const bucket = await openBucket()
  const port = 4270 + parallelIndex
  bucket.allowed = `http://127.0.0.1:${port}`
  const server = await startUnitexServer(port, settingsOf(bucket))
  // The server tried its links when it started.
  bucket.linked.length = 0
  try {
    const { app, page } = await start()
    await answerDialogs(app, { button: "Trust and connect" })
    await join(page, server, "ann")
    await button(page, "New project").click()
    await field(page, "Name").fill("Poster")
    await button(page, hostOf(server)).click()
    await button(page, "Create").click()
    await waitForEditor(page)
    await choose(page, () => button(page, "Add files").first().click(), {
      name: "notes.txt",
      mimeType: "application/octet-stream",
      buffer: Buffer.from([0, 1, 2, 255]),
    })
    await expect.poll(() => bucket.files.size).toBe(1)
    const [path] = bucket.files.keys()

    /** As the page does on a computer that has no copy yet. */
    const download = () =>
      page.evaluate(async (hash) => {
        const [server] = (await unitexDesktop.getServers!()) as { id: string }[]
        const project = location.href.split("/projects/")[1]!.slice(0, 36)
        const answer = (await unitexDesktop.askServer!({
          server: server!.id,
          method: "GET",
          path: `/api/v1/projects/${project}/files/${hash}`,
        } as never)) as { status: number; body: Uint8Array }
        return { status: answer.status, bytes: [...answer.body] }
      }, path!.split("/").at(-1)!)
    const file = { status: 200, bytes: [0, 1, 2, 255] }
    // The project has it a moment after the bucket.
    await expect.poll(download).toEqual(file)
    expect(bucket.linked).toEqual([`PUT ${path}`, `GET ${path}`])
  } finally {
    await server.stop()
    bucket.close()
  }
})
