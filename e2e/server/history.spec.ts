import { replaceAll } from "../app/app.ts"
import { nameDraft } from "../history.ts"
import { test, expect } from "./sync.ts"

test("shows what changed, puts back one passage and warns about new writing", async ({
  ann,
  ben,
  server,
}) => {
  const { page } = ann
  const button = (name: RegExp | string) =>
    page.getByRole("button", { name, exact: typeof name === "string" })
  const id = await ann.create("Paper", "Old passage.\nAnother line.")
  await ann.invite(id, ben, "editor")
  await ben.open(id)
  await expect(ben.text).toContainText("Old passage.")
  await nameDraft(page)
  const { latest } = await ann.call<{ latest: number }>(
    "GET",
    `/projects/${id}/history`
  )
  await page.goto("/")
  await replaceAll(ben.page, "Another line.")
  await expect
    .poll(
      async () =>
        (await ben.call<{ latest: number }>("GET", `/projects/${id}/history`))
          .latest
    )
    .toBeGreaterThan(latest)
  await server.sql(
    `update project_member set last_visit_at=now()-interval '1 day',last_visit_seq=${latest} where role='owner'`
  )
  const requests: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/history/parts/")) requests.push(request.url())
  })
  await ann.open(id)
  const notice = button(/changed this since/)
  await expect(notice).toBeVisible()
  expect(requests).toHaveLength(0)
  await notice.click()
  await expect(button("Put back")).toBeVisible()
  await button("Put back").click()
  await expect(ben.text).toContainText("Old passage.")
  await button("Undo").click()
  await expect(ben.text).not.toContainText("Old passage.")
  await button(/^First draft/).click()
  await button("Restore project…").click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toBeVisible()
  await ben.type("New sentence. ")
  await expect(dialog).toContainText("New sentence.")
  await dialog.getByRole("button", { name: "Restore anyway" }).click()
  await expect(ben.text).toContainText("Old passage.")
  await button("Back to editor").click()
  await expect(notice).toHaveCount(0)
  await ben.page.getByRole("menuitem", { name: "File", exact: true }).click()
  await ben.page.getByRole("menuitem", { name: /^Project history/ }).click()
  const naming = ben.page.getByRole("button", { name: "Name version" })
  await expect(naming).toBeVisible()
  await ann.call("PATCH", await ann.memberPath(id, "Ben Example"), {
    role: "viewer",
  })
  await expect(naming).toHaveCount(0)
  await expect(
    ben.page.getByRole("button", { name: /^First draft/ })
  ).toBeVisible()
  await expect(naming).toHaveCount(0)
  await expect(ben.page.getByRole("searchbox")).toHaveCount(0)
  await expect(
    ben.page.getByRole("button", { name: /Restore project/ })
  ).toHaveCount(0)
})
