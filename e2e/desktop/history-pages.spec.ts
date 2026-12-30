import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { delimiter, join } from "node:path"

import type { Page } from "@playwright/test"

import { goTo, isBuilt, problemCount, replaceAll, sheet } from "../app/app.ts"
import {
  lookAtBrokenPages,
  lookAtPages,
  paper,
  scrollerOf,
  writePaper,
  type Language,
} from "../history-paper.ts"
import { expect, test } from "./desktop.ts"

const isInstalled = (program: string) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .some((folder) => existsSync(join(folder, program)))

/** The files of the live build, and everything that is of older states. */
async function filesIn(data: string) {
  const names = await readdir(join(data, "builds"), { recursive: true })
  const isPast = (name: string) => /(^|[\\/])past[\\/]/.test(name)
  return {
    past: names.filter(isPast),
    live: names.filter((name) => !isPast(name) && !/past$/.test(name)).sort(),
  }
}
const sourceIn = async (data: string, name: string) => {
  const { live } = await filesIn(data)
  const path = live.find((path) => path.endsWith(name))!
  return readFile(join(data, "builds", path), "utf8")
}

async function writeWith(page: Page, language: Language) {
  await writePaper(page, language)
  if (language === "Typst") {
    await page.getByRole("button", { name: /^Engine/ }).click()
    await page.getByRole("menuitemradio", { name: "Typst CLI" }).click()
  }
  const number = page.getByRole("textbox", { name: "Page number" })
  await expect(page.getByText("of 3", { exact: true })).toBeAttached({
    timeout: 60_000,
  })
  // The pages of the second version, not still those of the first.
  await number.fill("1")
  await number.press("Enter")
  await expect(sheet(page, 1)).toContainText("fourteen", { timeout: 60_000 })
  await isBuilt(page, { timeout: 60_000 })
}

for (const [language, program, main] of [
  ["LaTeX", "latexmk", "main.tex"],
  ["Typst", "typst", "main.typ"],
] as const) {
  test(`shows the pages of older ${language} with ${program}, beside the folder of the live build`, async ({
    data,
    start,
  }) => {
    test.skip(!isInstalled(program), `No ${program} here`)
    test.setTimeout(180_000)
    const { page } = await start()
    await writeWith(page, language)
    const before = await filesIn(data)
    expect(before.past).toEqual([])

    await lookAtPages(page)
    // Only the live build's own folder has the present text.
    expect((await filesIn(data)).past.length).toBeGreaterThan(0)
    expect(await sourceIn(data, main)).toBe(paper(language, 2))

    await page.getByRole("button", { name: "Back to editor" }).click()
    await expect(scrollerOf(page)).toBeVisible()
    await expect.poll(async () => (await filesIn(data)).past).toEqual([])
    await isBuilt(page, { timeout: 60_000 })
    expect((await filesIn(data)).live).toEqual(before.live)
    await goTo(page, "harbours during one winter.")
    await page.keyboard.type(" It was cold.")
    await expect(sheet(page, 1)).toContainText("It was cold.", {
      timeout: 60_000,
    })
    await expect(problemCount(page)).toHaveCount(0)

    await replaceAll(page, paper(language, 2))
    await lookAtBrokenPages(page, language)
  })
}
