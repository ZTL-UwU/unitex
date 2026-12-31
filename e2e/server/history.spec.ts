import { fillNewProject, replaceAll, waitForEditor } from "../app/app.ts"
import { expectMark, openHistory, version } from "../history-paper.ts"
import { nameDraft } from "../history.ts"
import { test, expect } from "./sync.ts"

test("shows what changed, puts back one passage and warns about new writing", async ({
  ann,
  ben,
  server,
  gate,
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
  let asked = 0
  page.on("request", (request) => {
    if (request.url().includes("/history/parts/")) requests.push(request.url())
    if (request.url().endsWith(`/projects/${id}/history`)) asked++
  })
  await ann.open(id)
  const notice = button(/^Project history: .* changed this since/)
  await expect(notice).toBeVisible()
  // The button is in another place on phones, and keeps what it knows.
  const size = page.viewportSize()!
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(notice).toBeVisible()
  await page.setViewportSize(size)
  await expect(notice).toBeVisible()
  expect(asked).toBe(1)
  expect(requests).toHaveLength(0)
  await notice.click()
  await expect(button("Revert")).toBeVisible()
  // Opening the history fetches summary and parts in one request, without
  // extra `getHistory` calls.
  expect(asked).toBe(1)
  expect(requests).toHaveLength(1)
  await button("Revert").click()
  await expect(ben.text).toContainText("Old passage.")
  const range = button(/^From:/)
  const before = await range.innerText()
  gate.shut(true)
  const offline = page.getByRole("status").filter({ hasText: /^Offline$/ })
  await expect(offline).toBeVisible()
  await expect(range).toHaveText(before)
  await expect(button("Undo")).toBeDisabled()
  gate.shut(false)
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(offline).toBeHidden()
  await expect(range).toHaveText(before)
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
  await replaceAll(page, "Another line.")
  await expect(ben.text).not.toContainText("Old passage.")
  await ben.page.getByRole("button", { name: /^Project history/ }).click()
  const naming = ben.page.getByRole("button", { name: "Add tag" })
  await expect(naming).toBeVisible()
  await ann.call("PATCH", await ann.memberPath(id, "Ben Example"), {
    role: "viewer",
  })
  await expect(naming).toHaveCount(0)
  await ben.page.getByRole("button", { name: /^First draft/ }).click()
  await expect(
    ben.page.getByRole("button", { name: "From: First draft" })
  ).toBeVisible()
  await expect(ben.page.getByRole("button", { name: "To: Now" })).toBeVisible()
  const source = ben.page.locator("[data-source]")
  await expect(source).toContainText("Old passage.")
  await expect(source).not.toContainText(/Example|Today|Yesterday|\d\d:\d\d/i)
  await expect(ben.page.locator("[data-times]")).not.toContainText(
    /Example|Since your last visit/
  )
  await expect(
    ben.page.getByRole("heading", { name: "Today", exact: true })
  ).toHaveCount(0)
  await expect(ben.page.getByRole("button", { name: "Revert" })).toHaveCount(0)
  await expect(ben.page.getByRole("button", { name: "Filter" })).toHaveCount(0)
  await expect(
    ben.page.getByRole("button", { name: /Restore project/ })
  ).toHaveCount(0)
})

test("initial failure waits for retry and background failure keeps the open dialog", async ({
  ann,
  ben,
}) => {
  const { page } = ann
  const id = await ann.create("Draft")
  await ann.invite(id, ben, "editor")
  await ben.open(id)
  await nameDraft(page)
  await ann.type("Later. ")
  await expect(ben.text).toContainText("Later.")
  const path = "**/projects/" + id + "/history/parts/*"
  let fail = 500
  let attempts = 0
  await page.route(path, (route) => {
    attempts++
    return fail
      ? route.fulfill({
          status: fail,
          json: { code: "failed", message: "Failed" },
        })
      : route.continue()
  })
  await page.clock.install()
  await page.keyboard.press("ControlOrMeta+Shift+h")
  const retry = page.getByRole("button", { name: "Try again" })
  await expect(retry).toBeVisible()
  const count = attempts
  await page.clock.fastForward(12000)
  await expect(retry).toBeVisible()
  expect(attempts).toBe(count)
  fail = 0
  await retry.click()
  await page.getByRole("button", { name: /^First draft/ }).click()
  await page.getByRole("button", { name: "Restore project…" }).click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("button", { name: "Add tag" }).click()
  const field = page.getByRole("dialog").getByRole("textbox")
  await field.fill("Keep this")
  fail = 500
  const failed = page.waitForResponse(
    (response) =>
      response.url().includes("/history/parts/") && response.status() === 500
  )
  await ben.type("More. ")
  await failed
  fail = 0
  const recovered = page.waitForResponse(
    (response) => response.url().includes("/history/parts/") && response.ok()
  )
  await ben.type("Again. ")
  await recovered
  await expect(field).toHaveValue("Keep this")
  fail = 403
  await ben.type("Last. ")
  await expect(retry).toBeVisible()
  await expect(field).toHaveCount(0)
})

test("people who only read see the pages of tags, without who changed what", async ({
  ann,
  ben,
}) => {
  test.slow()
  const { page } = ann
  await page.goto("/")
  await fillNewProject(page, "Paper", "Typst")
  await waitForEditor(page)
  await replaceAll(page, "We measured twelve harbours.")
  const id = new URL(page.url()).pathname.split("/").at(-1)!
  await ann.invite(id, ben, "editor")
  await ben.open(id)
  await nameDraft(page)
  await replaceAll(ben.page, "We measured fourteen harbours.")
  await expect(ann.text).toContainText("fourteen")
  await openHistory(page)
  await version(page, "First draft").click()
  await expectMark(page, "added")
  await expect(page.locator(".preview-people")).toHaveText("BE")

  await ann.call("PATCH", await ann.memberPath(id, "Ben Example"), {
    role: "viewer",
  })
  await openHistory(ben.page)
  await version(ben.page, "First draft").click()
  await expectMark(ben.page, "added")
  await ben.page.keyboard.press("b")
  await expectMark(ben.page, "removed")
  await expect(ben.page.locator(".preview-people")).toHaveCount(0)
})
