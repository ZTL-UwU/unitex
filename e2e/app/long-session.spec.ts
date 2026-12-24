import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"

import type { Browser, CDPSession, Page } from "@playwright/test"

import {
  choose,
  drawing,
  goTo,
  menuItem,
  status,
  waitForEditor,
  zipOf,
} from "./app.ts"
import { expect, test } from "./server.ts"

const EDITS = Number(process.env.EDITS ?? 400)
const SECTIONS = 50
/** The one that is written in, and the page it is on. */
const PLACE = 25

const section = (number: number) => `
#pagebreak(weak: true)
= Section ${number}

Edited in section ${number}: start

${`#lorem(90) The value of $x_${number}$ follows from $sum_(k=0)^n k = (n(n+1))/2$.\n\n`.repeat(3)}
#table(columns: 4, ${Array.from({ length: 16 }, (_, i) => `[${number * i}]`).join(", ")})

- One of the points
- Another *important* one

$ integral_0^oo e^(-x^2) dif x = sqrt(pi) / 2 $
`

const paper = {
  "main.typ":
    `#set page(paper: "a4")\n#set par(justify: true)\n` +
    Array.from({ length: SECTIONS }, (_, i) => section(i + 1)).join(""),
}

/** Milliseconds until the page shows what the key changed. */
async function measureKey(page: Page, key: string): Promise<number> {
  await page.evaluate((number) => {
    const sheet = document.querySelector(
      `[role=group][aria-label="Page ${number}"]`
    )!
    const canvas = () => sheet.querySelector("canvas")
    const before = canvas()
    const scope = window as typeof window & { shown?: Promise<number> }
    scope.shown = new Promise((resolve) => {
      let pressed = 0
      addEventListener("keydown", () => (pressed = performance.now()), {
        capture: true,
        once: true,
      })
      const observer = new MutationObserver(() => {
        if (!canvas() || canvas() === before) return
        observer.disconnect()
        requestAnimationFrame(() => resolve(performance.now() - pressed))
      })
      observer.observe(sheet, { childList: true, subtree: true })
    })
  }, PLACE)
  await page.keyboard.press(key)
  return page.evaluate(
    () => (window as typeof window & { shown?: Promise<number> }).shown!
  )
}

/** Megabytes: the scripts' objects, and everything with engines and canvases. */
async function measureMemory(browser: Browser, session: CDPSession) {
  await session.send("HeapProfiler.collectGarbage")
  const { usedSize } = await session.send("Runtime.getHeapUsage")
  const { processInfo } = await (
    await browser.newBrowserCDPSession()
  ).send("SystemInfo.getProcessInfo")
  const kilobytes = processInfo
    .filter(({ type }) => type === "renderer")
    .map(({ id }) => {
      const file = `/proc/${id}/smaps_rollup`
      return existsSync(file)
        ? Number(/^Pss:\s+(\d+)/m.exec(readFileSync(file, "utf8"))![1])
        : Number(execFileSync("ps", ["-o", "rss=", "-p", String(id)]))
    })
  return {
    heap: usedSize / 2 ** 20,
    renderer: Math.max(...kilobytes) / 2 ** 10,
  }
}

const quantile = (values: readonly number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.floor(share * (values.length - 1))]!

test("stays fast and small over hundreds of edits in 50 pages", async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000)
  await page.goto("/")
  await choose(
    page,
    () => menuItem(page, page.getByRole("button", { name: "Import" }), "Zip"),
    { name: "long.zip", mimeType: "application/zip", buffer: zipOf(paper) }
  )
  await waitForEditor(page)
  await expect(drawing(page)).toBeVisible({ timeout: 60_000 })
  await expect(status(page, "Up to date")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(`/ ${SECTIONS}`)).toBeVisible()

  await goTo(page, `Edited in section ${PLACE}: start`)
  const pageNumber = page.getByRole("textbox", { name: "Page" })
  await pageNumber.fill(String(PLACE))
  await pageNumber.press("Enter")
  await expect(drawing(page, PLACE)).toBeVisible()
  await goTo(page, `Edited in section ${PLACE}: start`)

  const session = await page.context().newCDPSession(page)
  const delays: number[] = []
  const memory: Awaited<ReturnType<typeof measureMemory>>[] = []
  for (let i = 0; i < EDITS; i++) {
    // Words are written and some of them taken back, as people do.
    const key = i % 10 === 9 ? "Backspace" : i % 6 === 5 ? "." : "abcde"[i % 5]!
    delays.push(await measureKey(page, key))
    if (i % 100 === 99) memory.push(await measureMemory(browser, session))
  }

  const [first, last] = [delays.slice(0, 100), delays.slice(-100)]
  const summary = {
    delays: Array.from({ length: EDITS / 100 }, (_, i) => {
      const some = delays.slice(i * 100, (i + 1) * 100)
      return `${quantile(some, 0.5).toFixed(0)} ms, 95%: ${quantile(some, 0.95).toFixed(0)} ms`
    }),
    memory: memory.map(
      ({ heap, renderer }) =>
        `${heap.toFixed(0)} MB, all: ${renderer.toFixed(0)} MB`
    ),
  }
  test.info().annotations.push({
    type: "numbers",
    description: JSON.stringify(summary),
  })
  if (process.env.SHOW_NUMBERS) console.log(summary)

  // Generous, because the machine may be busy.
  expect(quantile(first, 0.5)).toBeLessThan(1500)
  expect(quantile(last, 0.5)).toBeLessThan(quantile(first, 0.5) * 1.5 + 50)
  expect(memory.at(-1)!.heap).toBeLessThan(memory[0]!.heap * 1.3 + 10)
  expect(memory.at(-1)!.renderer).toBeLessThan(memory[0]!.renderer * 1.4 + 50)
})
