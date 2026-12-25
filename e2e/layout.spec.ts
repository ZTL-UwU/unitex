import type { Locator } from "@playwright/test"

import { fromMenu } from "./menus.ts"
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

  test("the header of the problems has their count, in every view", async ({
    page,
  }) => {
    const problems = page.getByRole("region", { name: "Problems" })
    const count = page.getByRole("button", { name: "2 warnings" })
    for (const view of ["Preview", "Editor", "Editor and preview"]) {
      await fromMenu(page, "View", view)
      // Nowhere else, such as in the top bar.
      await expect(count).toHaveCount(1)
      await expect(problems.locator(count)).toBeInViewport({ ratio: 1 })
    }
    const problem = problems.getByRole("listitem").getByRole("button").first()
    expect(await takesFocus(problem)).toBe(false)
    const closed = await heightOf(problems)

    await count.click()
    await expect(problem).toBeInViewport()
    expect(await takesFocus(problem)).toBe(true)
    await problems.getByRole("button", { name: "Close" }).click()
    await expect.poll(() => heightOf(problems)).toBe(closed)
  })

  test("the view shows the editor, the preview or both", async ({ page }) => {
    const editor = page.getByRole("main", { name: "Editor" })
    const preview = page.getByRole("region", { name: "Preview" })
    const share = await widthOf(editor)

    await fromMenu(page, "View", "Editor")
    await expect(preview).toBeHidden()
    await fromMenu(page, "View", "Preview")
    await expect(editor).toBeHidden()
    await expect(preview).toBeVisible()
    await fromMenu(page, "View", "Editor and preview")
    await expect(editor).toBeVisible()
    expect(await widthOf(editor)).toBeCloseTo(share, 0)
  })

  test("the menu bar works with the keyboard, and gives the focus back", async ({
    page,
  }) => {
    const { keyboard } = page
    const text = page.locator(".monaco-editor").getByRole("textbox").first()
    const item = (name: string) => page.getByRole("menuitem", { name })
    await page.locator(".view-line").first().click()
    await expect(text).toBeFocused()

    await page.getByRole("button", { name: "Hide files" }).focus()
    await keyboard.press("Tab")
    await expect(item("File")).toBeFocused()
    await keyboard.press("ArrowDown")
    await expect(item("New file")).toBeFocused()
    await keyboard.press("ArrowRight")
    await expect(page.getByRole("menu", { name: "View" })).toBeVisible()
    await keyboard.press("Escape")
    await expect(item("View")).toBeFocused()

    await keyboard.press("ArrowDown")
    await expect(page.locator(":focus")).toHaveText("Editor")
    await keyboard.press("Enter")
    await expect(page.getByRole("region", { name: "Preview" })).toBeHidden()
    // Typing goes on, and also after someone only looked with the mouse.
    await expect(text).toBeFocused()
    await item("File").click()
    await expect(item("New file")).toBeVisible()
    await keyboard.press("Escape")
    await expect(text).toBeFocused()
  })

  test("a menu that is gone late does not take the focus from the next", async ({
    page,
  }) => {
    const item = (name: string) => page.getByRole("menuitem", { name })
    await item("File").focus()
    await page.keyboard.press("ArrowDown")
    await expect(item("New file")).toBeFocused()
    // On a slow computer, both fade out until the same frame.
    const animations = await page.evaluateHandle(() => {
      const ends: (() => void)[] = []
      const real = Element.prototype.getAnimations
      Element.prototype.getAnimations = function (options) {
        if (!this.matches("[role=menu][data-closed]")) {
          return real.call(this, options)
        }
        const finished = new Promise<void>((resolve) => ends.push(resolve))
        return [{ finished, pending: false, playState: "running" }] as never
      }
      return ends
    })
    await page.keyboard.press("ArrowRight")
    await expect(page.locator("[role=menu][data-menu=View]")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect
      .poll(() => animations.evaluate((ends) => ends.length))
      .toBeGreaterThanOrEqual(2)
    await animations.evaluate((ends) => {
      for (const end of ends.reverse()) end()
    })
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(item("View")).toBeFocused()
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

test("a phone has the same commands in one menu", async ({
  page,
  openSample,
}) => {
  await openSample("main")
  const banner = page.getByRole("banner")
  const commands = async (button: Locator) => {
    await button.click()
    await expect(page.getByRole("menu")).toBeVisible()
    const names = await page
      .getByRole("menu")
      .locator("[role^=menuitem]")
      .allTextContents()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    return names
  }
  const inBar: string[] = []
  for (const name of ["File", "View", "Help"]) {
    inBar.push(...(await commands(banner.getByRole("menuitem", { name }))))
  }
  await page.setViewportSize({ width: 390, height: 800 })
  const more = banner.getByRole("button", { name: "More", exact: true })
  expect(await commands(more)).toEqual(
    // There is no room for both.
    inBar.filter((name) => name !== "Editor and preview")
  )
})

test("the top bar has space for everything at every width", async ({
  page,
  openSample,
}) => {
  // With the longest names there are, and more people than fit.
  await openSample("crowded")
  for (const width of [320, 360, 640, 768, 1024]) {
    await page.setViewportSize({ width, height: 700 })
    const buttons = page.getByRole("banner").locator("button")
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

  // The middle of the window, not of what its buttons leave.
  const name = (await page
    .getByRole("banner")
    .getByRole("heading")
    .boundingBox())!
  const { width } = page.viewportSize()!
  expect(Math.abs(name.x + name.width / 2 - width / 2)).toBeLessThan(1)
})
