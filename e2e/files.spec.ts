import { expect, test } from "./sample.ts"

test("the tree works with the keyboard", async ({ page, openSample }) => {
  await openSample("main")
  const item = (name: string) => page.getByRole("treeitem", { name })
  const press = (key: string) => page.keyboard.press(key)

  // One tab stop: the open file.
  await expect(page.locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1)
  await item("methods.tex").focus()

  await press("ArrowLeft")
  await expect(item("chapters")).toBeFocused()
  await press("ArrowLeft")
  await expect(item("chapters")).toHaveAttribute("aria-expanded", "false")
  await expect(item("methods.tex")).toHaveCount(0)
  await press("ArrowDown")
  await expect(item("figures")).toBeFocused()
  await press("ArrowRight")
  await expect(item("figures")).toHaveAttribute("aria-expanded", "true")
  await press("ArrowRight")
  await expect(item("salinity.pdf")).toBeFocused()
  await expect(item("salinity.pdf")).toHaveAttribute("aria-level", "2")
  await press("End")
  await expect(item("references.bib")).toBeFocused()
  await press("Home")
  await expect(item("chapters")).toBeFocused()

  await page.keyboard.type("es")
  await expect(item("estuary.sty")).toBeFocused()
  await press("Enter")
  await expect(item("estuary.sty")).toHaveAttribute("aria-selected", "true")
  await expect(page.getByRole("tab", { name: "estuary.sty" })).toHaveAttribute(
    "aria-selected",
    "true"
  )
})

test("the tabs work with the keyboard", async ({ page, openSample }) => {
  await openSample("main")
  const tab = (name: string) => page.getByRole("tab", { name })
  await expect(page.getByRole("tab")).toHaveCount(3)

  await tab("methods.tex").focus()
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  const selected = page.getByRole("tab", { selected: true })
  await expect(selected).toBeFocused()
  const closed = (await selected.getAttribute("title"))!

  await page.keyboard.press("Delete")
  await expect(
    page.getByTitle(closed, { exact: true }).and(page.getByRole("tab"))
  ).toHaveCount(0)
  await expect(page.locator('[role="tab"]:focus')).toHaveCount(1)
  await page.keyboard.press("Delete")
  await page.keyboard.press("Delete")
  await expect(page.getByText("No file open")).toBeVisible()
})

test("a tab closes with its button", async ({ page, openSample }) => {
  await openSample("main")
  await page.getByTitle("Close methods.tex").click()
  await expect(page.getByRole("tab", { name: "methods.tex" })).toHaveCount(0)
  await expect(page.getByRole("tab", { selected: true })).toHaveCount(1)
})

test("a problem opens its file, and hidden kinds stay hidden", async ({
  page,
  openSample,
}) => {
  await openSample("document-errors")
  const problems = page.getByRole("region", { name: "Problems" })
  await problems.getByRole("button", { name: /Overfull/ }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("tab", { selected: true })).toHaveAccessibleName(
    "introduction.tex"
  )
  await problems.getByRole("button", { name: "2 warnings" }).click()
  await expect(problems.getByRole("listitem")).toHaveCount(2)
})
