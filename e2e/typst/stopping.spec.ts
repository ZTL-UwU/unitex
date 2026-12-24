import { expect, test } from "./server.ts"

/** Takes minutes. Typst itself stops a `while` that goes on too long. */
const endless =
  "#let n = 0\n#for a in range(30000) { for b in range(30000) { n += 1 } }\n#n"

/** Needs one piece of 2 GiB, which is more than there can be. */
const huge = "#let a = (0,)\n#for _ in range(40) { a += a }\n#a.len()"

test("a cancelled build stops at once, and the next is complete", async ({
  page,
}) => {
  const result = await page.evaluate(async (endless) => {
    const session = await typstTest.open({ "main.typ": "One", "b.typ": "Two" })
    await session.compile()
    await session.update({ "main.typ": endless })
    const stopped = await session.compile({ cancelAfterMs: 300 })
    await session.update({ "main.typ": '#include "b.typ"' })
    const next = await session.compile()
    return { stopped, next, pages: await session.draw() }
  }, endless)
  expect(result.stopped.last).toEqual({ type: "cancelled", revision: 1 })
  expect(result.stopped.previews).toEqual([])
  expect(result.stopped.milliseconds).toBeLessThan(1500)
  // Its files came from what the session kept.
  expect(result.next.last).toEqual({ type: "done", revision: 2, ok: true })
  expect(result.next.previews).toMatchObject([{ full: true }])
  expect(result.pages).toHaveLength(1)
  await expect.poll(() => page.workers().length).toBe(1)
})

test("a build that takes too long ends the session and its worker", async ({
  page,
}) => {
  const result = await page.evaluate(async (endless) => {
    const session = await typstTest.open({ "main.typ": endless }, undefined, {
      timeoutMs: 1000,
    })
    const { last, milliseconds } = await session.compile()
    const reasons = []
    for (const action of [
      () => session.compile(),
      () => session.exportPdf(),
      () => session.update({ "main.typ": "Hello" }),
    ]) {
      reasons.push(
        await action().then(
          () => "worked",
          (error: { data: { reason: string } }) => error.data.reason
        )
      )
    }
    await session.close()
    return { last, milliseconds, reasons }
  }, endless)
  expect(result.last).toEqual({
    type: "failed",
    revision: 0,
    reason: "timeout",
    detail: "Stopped after 1000 ms",
  })
  expect(result.milliseconds).toBeLessThan(2500)
  expect(result.reasons).toEqual(["usage", "usage", "usage"])
  await expect.poll(() => page.workers().length).toBe(0)
})

test("says so when the memory is used up, and ends the worker", async ({
  page,
}) => {
  const last = await page.evaluate(async (huge) => {
    const session = await typstTest.open({ "main.typ": huge })
    return (await session.compile()).last
  }, huge)
  expect(last).toMatchObject({ type: "failed", reason: "memory" })
  await expect.poll(() => page.workers().length).toBe(0)

  // The next session has a worker of its own.
  const next = await page.evaluate(async () => {
    const session = await typstTest.open({ "main.typ": "Hello" })
    return (await session.compile()).last
  })
  expect(next).toMatchObject({ type: "done", ok: true })
})

test("closing a session ends its worker", async ({ page }) => {
  await page.evaluate(async (endless) => {
    const session = await typstTest.open({ "main.typ": endless })
    const build = session.compile()
    await session.close()
    await build
  }, endless)
  await expect.poll(() => page.workers().length).toBe(0)
})

test("exports the files of the last compile", async ({ page }) => {
  const exports = await page.evaluate(async (endless) => {
    const session = await typstTest.open({ "main.typ": "One" })
    await session.compile()
    await session.update({ "main.typ": "One\n#pagebreak()\nTwo" })
    const before = await session.exportPdf()
    await session.compile()
    const after = await session.exportPdf()

    // In a new worker, which has built nothing.
    const stopped = session.exportPdf().catch(() => null)
    session.cancel()
    await stopped
    const restarted = await session.exportPdf()

    await session.update({ "main.typ": "#nosuch" })
    await session.compile()
    const broken = await session.exportPdf()
    await session.update({ "main.typ": endless })
    await session.compile({ cancelAfterMs: 100 })
    return { before, after, restarted, broken }
  }, endless)

  const pageCount = (base64: string) =>
    /\/Count (\d+)/.exec(Buffer.from(base64, "base64").toString("latin1"))?.[1]
  const { before, after, restarted, broken } = exports
  expect(before.revision).toBe(0)
  expect(pageCount(before.base64)).toBe("1")
  expect(after.revision).toBe(1)
  expect(pageCount(after.base64)).toBe("2")
  expect(pageCount(restarted.base64)).toBe("2")
  expect(broken).toMatchObject({
    revision: 2,
    base64: "",
    items: [{ severity: "error" }],
  })
})
