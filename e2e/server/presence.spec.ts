import type { Page } from "@playwright/test"

import { file, lines, tab } from "../app/app.ts"
import { expect, test } from "./sync.ts"

/** Those of the others. */
const carets = (page: Page) => page.locator(".remote-caret")
const here = (page: Page, who = "Ben Example is here") =>
  page.getByRole("banner").getByRole("button", { name: who })

test("carets of others follow the text, and go when their owner does", async ({
  ann,
  ben,
}) => {
  const id = await ann.create("Thesis")
  await ann.invite(id, ben, "editor")
  await ben.open(id)
  await ben.type("Ben. ")
  await expect(carets(ann.page)).toHaveCount(1)
  await expect(ann.page.locator(".remote-label")).toHaveText("Ben Example")

  // Both type in one line at once.
  await lines(ann.page).click()
  await ann.page.keyboard.press("Control+Home")
  await Promise.all([
    ann.page.keyboard.type("Ann writes this. ", { delay: 20 }),
    ben.page.keyboard.type("Ben writes that. ", { delay: 20 }),
  ])
  await expect(ann.text).toContainText(
    /Ann.writes.this\..Ben\..Ben.writes.that\..The/
  )
  const left = (page: Page, caret: string) =>
    page
      .locator(caret)
      .evaluate((element) => Math.round(element.getBoundingClientRect().left))
  await expect
    .poll(() => left(ann.page, ".remote-caret"))
    .toBeCloseTo(await left(ben.page, ".cursor"), -1)

  // The end of one's own connection takes away what is no longer true.
  await ann.goOffline()
  await expect(carets(ann.page)).toHaveCount(0)
  await expect(here(ann.page)).toHaveCount(0)
  // The sign for that takes no button off the smallest phone.
  await ann.page.setViewportSize({ width: 320, height: 700 })
  await expect(
    ann.page
      .getByRole("banner")
      .getByRole("button", { name: "More", exact: true })
  ).toBeInViewport({ ratio: 1 })
  await ann.page.setViewportSize({ width: 1280, height: 720 })
  await ann.goOnline()
  await expect(carets(ann.page)).toHaveCount(1)
  await ben.page.close()
  await expect(carets(ann.page)).toHaveCount(0)
})

test("the top bar says who is there, and leads to them", async ({
  ann,
  ben,
}) => {
  const id = await ann.create("Report")
  await ann.invite(id, ben, "viewer")
  await expect(here(ann.page)).toHaveCount(0)
  await ben.open(id)
  // A second window does not make a second person.
  const second = await ben.page.context().newPage()
  await second.goto(`/server/projects/${id}`)
  await file(second, "references.bib").click()
  await lines(second).click()
  await second.keyboard.press("Control+End")
  await expect(file(ann.page, "references.bib")).toHaveAccessibleName(
    /Ben Example is here/
  )

  await here(ann.page).click()
  const items = ann.page.getByRole("menu").getByRole("menuitem")
  await expect(items).toHaveCount(1)
  await expect(items).toContainText("references.bib · Read only")
  await items.click()
  await expect(tab(ann.page, "references.bib")).toHaveAttribute(
    "aria-selected",
    "true"
  )
  // Not only to the file: the caret is where Ben's is.
  await expect(carets(ann.page)).toBeInViewport()
  const place = await second.locator(".cursor").boundingBox()
  await expect
    .poll(async () => (await ann.page.locator(".cursor").boundingBox())?.y)
    .toBeCloseTo(place!.y, -1)

  await ann.call("PATCH", `/projects/${id}`, { name: "Final report" })
  await expect(
    ben.page.getByRole("heading", { level: 1, name: "Final report" })
  ).toBeVisible()
  await ben.page.context().close()
  await expect(here(ann.page)).toHaveCount(0)
})
