import type { Locator } from "@playwright/test"

import { expect, test } from "./sample.ts"

const widthOf = async (locator: Locator) => (await locator.boundingBox())!.width
/** Whether the keyboard could get there. It cannot in an inert panel. */
const takesFocus = (locator: Locator) =>
  locator.evaluate((element: HTMLElement) => {
    element.focus()
    return document.activeElement === element
  })
const heightOf = async (locator: Locator) =>
  (await locator.boundingBox())!.height

test.describe("panels", () => {
  test.beforeEach(({ openSample }) => openSample("main").then(() => {}))

  test("resize by dragging", async ({ page }) => {
    const files = page.getByRole("navigation", { name: "Files" })
    const before = await widthOf(files)
    const handle = page.getByRole("separator", { name: "Resize files" })
    const { x, y, height } = (await handle.boundingBox())!
    await page.mouse.move(x, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + 80, y + height / 2, { steps: 4 })
    await page.mouse.up()
    expect(await widthOf(files)).toBeCloseTo(before + 80, -1)
  })

  test("resize with the arrow keys", async ({ page }) => {
    const preview = page.getByRole("region", { name: "Preview" })
    const before = await widthOf(preview)
    const handle = page.getByRole("separator", { name: "Resize preview" })
    await handle.focus()
    await page.keyboard.press("ArrowLeft")
    expect(await widthOf(preview)).toBeGreaterThan(before)

    const problems = page.getByRole("region", { name: "Problems" })
    await page.getByRole("button", { name: "Show problems" }).click()
    const open = await heightOf(problems)
    await page.getByRole("separator", { name: "Resize problems" }).focus()
    await page.keyboard.press("ArrowUp")
    expect(await heightOf(problems)).toBeGreaterThan(open)
  })

  test("the files close, leave the tab order and come back as wide", async ({
    page,
  }) => {
    const files = page.getByRole("navigation", { name: "Files" })
    const before = await widthOf(files)
    await page.getByRole("button", { name: "Hide files" }).press("Enter")
    await expect(files).toBeHidden()
    expect(await takesFocus(page.getByRole("treeitem").first())).toBe(false)

    await page.getByRole("button", { name: "Show files" }).press("Enter")
    await expect(files).toBeVisible()
    expect(await widthOf(files)).toBeCloseTo(before, 0)
  })

  test("the problems keep their header when closed", async ({ page }) => {
    const problems = page.getByRole("region", { name: "Problems" })
    await expect(
      problems.getByRole("button", { name: "2 warnings" })
    ).toBeVisible()
    const problem = problems.getByRole("listitem").getByRole("button").first()
    expect(await takesFocus(problem)).toBe(false)
    const closed = await heightOf(problems)

    // The build status in the top bar opens them too.
    await page.getByRole("button", { name: "2 warnings" }).first().click()
    await expect(problem).toBeInViewport()
    expect(await takesFocus(problem)).toBe(true)
    await problems.getByRole("button", { name: "Close" }).click()
    await expect.poll(() => heightOf(problems)).toBe(closed)
  })

  test("the view shows the editor, the preview or both", async ({ page }) => {
    const editor = page.getByRole("main", { name: "Editor" })
    const preview = page.getByRole("region", { name: "Preview" })
    const share = await widthOf(editor)
    const view = page.getByRole("group", { name: "View" })

    await view.getByRole("button", { name: "Editor" }).click()
    await expect(preview).toBeHidden()
    await view.getByRole("button", { name: "Preview" }).click()
    await expect(editor).toBeHidden()
    await expect(preview).toBeVisible()
    await view.getByRole("button", { name: "Split" }).click()
    await expect(editor).toBeVisible()
    expect(await widthOf(editor)).toBeCloseTo(share, 0)
  })

  test("F6 moves between the panels and returns to the same place", async ({
    page,
  }) => {
    await page.getByRole("treeitem", { name: "main.tex" }).focus()
    await page.keyboard.press("F6")
    await expect(page.getByRole("main", { name: "Editor" })).toBeFocused()
    await page.keyboard.press("F6")
    await expect(page.getByRole("region", { name: "Problems" })).toBeFocused()
    await page.keyboard.press("F6")
    await expect(page.getByRole("region", { name: "Preview" })).toBeFocused()
    await page.keyboard.press("F6")
    await expect(page.getByRole("treeitem", { name: "main.tex" })).toBeFocused()
    await page.keyboard.press("Shift+F6")
    await expect(page.getByRole("region", { name: "Preview" })).toBeFocused()
  })
})

test("the editor stays mounted when the window gets narrow and wide again", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  const text = page.locator(".monaco-editor")
  await text.evaluate((element) => element.setAttribute("data-same", ""))
  for (const width of [420, 800, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(text).toBeVisible()
    await expect(text).toHaveAttribute("data-same")
  }
  await expect(page.getByRole("region", { name: "Preview" })).toBeVisible()
})

test("a narrow window shows one panel and slides the files in", async ({
  page,
  openSample,
}) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await openSample("main")
  const editor = page.getByRole("main", { name: "Editor" })
  const preview = page.getByRole("region", { name: "Preview" })
  await expect(editor).toBeVisible()
  await expect(preview).toBeHidden()

  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await expect(preview).toBeVisible()
  await expect(editor).toBeHidden()

  await page.getByRole("button", { name: "Show files" }).click()
  await page.getByRole("treeitem", { name: "references.bib" }).click()
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(
    page.getByRole("tab", { name: "references.bib" })
  ).toHaveAttribute("aria-selected", "true")

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - innerWidth
  )
  expect(overflow).toBe(0)
})

test("the top bar has space for everything at every width", async ({
  page,
  openSample,
}) => {
  // With the longest names there are, and more people than fit.
  await openSample("crowded")
  for (const width of [320, 360, 640, 768, 1024]) {
    await page.setViewportSize({ width, height: 700 })
    const buttons = page.getByRole("banner").getByRole("button")
    await expect
      .poll(async () => {
        const boxes = await Promise.all(
          (await buttons.all()).map((button) => button.boundingBox())
        )
        return Math.max(...boxes.map((box) => box!.x + box!.width))
      }, `at ${width} px`)
      .toBeLessThanOrEqual(width)
  }
})

test("the top bar keeps clear of the window's own buttons", async ({
  page,
  openSample,
}) => {
  await openSample("desktop-title-bar")
  const first = page.getByRole("button", { name: "Hide files" })
  expect((await first.boundingBox())!.x).toBeGreaterThanOrEqual(78)
})
