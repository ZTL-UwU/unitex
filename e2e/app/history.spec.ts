import { findProblems } from "../accessibility.ts"
import { expect, test } from "../fixtures.ts"
import { localHistory, nameDraft } from "../history.ts"
import { openHistory } from "../history-paper.ts"
import { plainPdf } from "../preview-files.ts"
import { choose, createProject, waitForEditor } from "./app.ts"

test("compares and restores a version in this browser", async ({ page }) => {
  await page.goto("/")
  await localHistory(page)
})

test("shows a changed PDF beside the one before, with all its pages", async ({
  page,
}) => {
  await page.goto("/")
  await createProject(page, "Paper", "Typst")
  await waitForEditor(page)
  const add = (pages: number) =>
    choose(
      page,
      () => page.getByRole("button", { name: "Add files" }).click(),
      {
        name: "plot.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(plainPdf(pages)),
      }
    )
  await add(1)
  await expect(page.getByRole("tab", { name: "plot.pdf" })).toBeVisible()
  await nameDraft(page)
  await add(3)
  await page.getByRole("button", { name: "Replace" }).click()
  await openHistory(page)
  await page.getByRole("button", { name: /^First draft/ }).click()

  const file = page.getByRole("region", { name: "plot.pdf" })
  const before = file.getByRole("figure", { name: "Before" })
  const now = file.getByRole("figure", { name: "Now" })
  await expect(before.locator("canvas")).toBeVisible()
  await expect(now.locator("canvas").first()).toBeVisible()
  await expect(file.getByRole("button", { name: /zoom/i })).toHaveCount(0)
  // Nothing is between the pictures and the sides of the file.
  const sides = async (part: typeof file) => {
    const { x, width } = (await part.boundingBox())!
    return [x, x + width]
  }
  const [left, right] = await sides(file)
  const [first, second] = [await sides(before), await sides(now)]
  expect(first[0]).toBeCloseTo(left!, 0)
  expect(second[0]! - first[1]!).toBeCloseTo(1, 0)
  expect(second[1]).toBeCloseTo(right!, 0)
  const drawn = await sides(before.locator("canvas"))
  expect(Math.abs(drawn[0]! - first[0]!)).toBeLessThan(1)
  expect(Math.abs(drawn[1]! - first[1]!)).toBeLessThan(1)

  const last = now.getByRole("img", { name: /3\/3$/ })
  await expect(last).not.toBeInViewport({ ratio: 0.9 })
  await now.getByRole("group").focus()
  await page.keyboard.press("End")
  await expect(last).toBeInViewport({ ratio: 0.9 })
  await expect(last.locator("canvas")).toBeVisible()
  expect(await findProblems(page)).toEqual([])
})
