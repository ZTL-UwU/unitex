import { resolve } from "node:path"

import { build } from "vite"

import { isTypstWorker, typstWorkerPolicy } from "@unitex/compiler-typst/policy"
import { policy } from "../policy.ts"
import { expect, test } from "./server.ts"

test.afterEach(({ typstServer }) => {
  typstServer.workerPolicy = typstWorkerPolicy
})

test("the compiler runs in the worker, and eval fails in the page", async ({
  page,
  pageErrors,
}) => {
  expect(policy).not.toContain("'unsafe-eval'")
  const result = await page.evaluate(async () => {
    const session = await typstTest.open({ "main.typ": "Hello" })
    const { last } = await session.compile()
    const pages = await session.draw()
    await session.close()
    return { last, pages }
  })
  expect(result.last).toEqual({ type: "done", revision: 0, ok: true })
  // The renderer draws in the page, under the page's policy.
  expect(result.pages).toHaveLength(1)
  expect(result.pages[0]!.ink).toBeGreaterThan(20)
  expect(await page.evaluate(() => typstTest.evalInPage)).toBe("EvalError")
  // Only that attempt was refused.
  expect(pageErrors.filter((text) => !text.includes("'unsafe-eval'"))).toEqual(
    []
  )
})

test("says why if the worker is sent with the page's policy", async ({
  page,
  typstServer,
}) => {
  typstServer.workerPolicy = policy
  const error = await page.evaluate(() =>
    typstTest.open({ "main.typ": "Hello" }).then(
      () => null,
      (error: { data: unknown }) => error.data
    )
  )
  expect(error).toMatchObject({
    reason: "crash",
    detail: expect.stringContaining("Content Security Policy"),
  })
})

test("the worker can connect to nothing and load nothing", async ({ page }) => {
  await page.evaluate(() => typstTest.open({ "main.typ": "Hello" }))
  const [worker] = page.workers()
  const attempts = await worker!.evaluate(async () => {
    const outcome = (action: () => unknown) =>
      Promise.resolve()
        .then(action)
        .then(
          () => "worked",
          (error: unknown) => (error as Error).name
        )
    const { origin } = location
    const events = (open: () => WebSocket | Worker) =>
      new Promise<string>((resolve) => {
        try {
          const target = open()
          target.addEventListener("open", () => resolve("worked"))
          target.addEventListener("message", () => resolve("worked"))
          target.addEventListener("error", () => resolve("error"))
        } catch (error) {
          resolve((error as Error).name)
        }
      })
    return {
      fetch: await outcome(() => fetch(`${origin}/icon.svg`)),
      import: await outcome(() => import(`${origin}/icon.svg`)),
      socket: await events(
        () => new WebSocket(origin.replace("http", "ws") + "/")
      ),
      worker: await events(() => new Worker(`${origin}/icon.svg`)),
    }
  })
  expect(Object.values(attempts)).not.toContain("worked")
  expect(attempts.fetch).toBe("TypeError")
})

test("the compiler and its 17 fonts are files of our own", async ({
  page,
  typstServer,
}) => {
  typstServer.requests.length = 0
  await page.reload()
  await page.evaluate(() => typstTest.open({ "main.typ": "Hello" }))
  const { requests } = typstServer
  const fonts = requests.filter((path) => /\.[ot]tf$/.test(path))
  expect(new Set(fonts).size).toBe(17)
  expect(
    requests.filter((path) => /compiler_bg.*\.wasm$/.test(path))
  ).toHaveLength(1)
})

test("one script of a production build gets the worker's policy", async () => {
  const root = resolve(import.meta.dirname, "../../apps/web")
  const result = await build({
    root,
    logLevel: "error",
    build: {
      write: false,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 10_000,
      rolldownOptions: {
        // The app, the page with the viewer and its renderer, and the driver.
        input: ["index.html", "sample.html", "src/sample/typst/index.html"].map(
          (page) => resolve(root, page)
        ),
      },
    },
  })
  const files = [result].flat().flatMap((r) => ("output" in r ? r.output : []))
  expect(files.length).toBeGreaterThan(20)
  expect(
    files.filter(({ fileName }) => isTypstWorker(`/${fileName}`))
  ).toHaveLength(1)
})
