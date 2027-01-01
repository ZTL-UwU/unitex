import type { Browser, Locator, Page } from "@playwright/test"

import { findProblems } from "../accessibility.ts"
import { playPackageSites } from "../package-sites.ts"
import { expect, password, people, test } from "./server.ts"

const button = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("button", { name })
const field = (page: Page, name: string) =>
  page.getByRole("textbox", { name, exact: true })
const title = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { level: 2, name })
/** The bar says which project it is. */
const opened = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name })
/** In the list. */
const project = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ hasText: name })

async function choose(page: Page, menu: string | RegExp, item: string) {
  await button(page, menu).click()
  await page.getByRole("menuitem", { name: item }).click()
}

/** In the cloud, which is where new projects go. */
async function createProject(page: Page, name: string) {
  await page.goto("/")
  await button(page, "New project").click()
  await field(page, "Name").fill(name)
  await button(page, "Create").click()
  await expect(opened(page, name)).toBeVisible()
}

async function share(page: Page, name: string) {
  await page.goto("/")
  await choose(page, `Actions for ${name}`, "Share")
  return page.getByRole("dialog", { name: `Share ${name}` })
}

async function createLink(page: Page) {
  await button(page, "Create link").click()
  return field(page, "Invitation link").inputValue()
}

async function expectDead(page: Page, link: string) {
  // Only the part after the # differs, which loads no page.
  await page.goto("/")
  await page.goto(link)
  await expect(page.getByRole("alert")).toContainText("ask for a new one")
}

/** Another person, at another computer. */
async function newPage(browser: Browser, baseURL: string | undefined) {
  const context = await browser.newContext({ baseURL })
  await playPackageSites(context)
  return context.newPage()
}

test("the first account needs the code from the log", async ({
  page,
  server,
}) => {
  await page.goto("/")
  await button(page, "Create the first account").click()
  await field(page, "Setup code").fill("a-wrong-code")
  await field(page, "Name").fill(people.ann.name)
  await field(page, "Email").fill(people.ann.email)
  await field(page, "Password").fill(password)
  await button(page, "Create account").click()
  await expect(field(page, "Setup code")).toBeFocused()
  await expect(field(page, "Setup code")).toHaveAccessibleDescription(
    /not the code from the log/
  )

  await field(page, "Setup code").fill(server.setupCode)
  await page.keyboard.press("Enter")
  await expect(title(page, "Projects")).toBeVisible()
  await expect(button(page, `AE, account of ${people.ann.name}`)).toBeVisible()
})

test("signing out hides what is on the server, and signing in shows it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "ann")
  await createProject(page, "Budget")
  const address = page.url()
  await page.goto("/")
  await expect(project(page, "Budget")).toContainText("Cloud · Owner")

  await choose(page, /account of/, "Sign out")
  await expect(button(page, "Sign in")).toBeVisible()
  await expect(project(page, "Budget")).toHaveCount(0)

  // The address of a project leads back to it.
  await page.goto(address)
  await field(page, "Email").fill(people.ann.email)
  await field(page, "Password").fill("not my password")
  await page.keyboard.press("Enter")
  await expect(field(page, "Password")).toHaveAccessibleDescription(/is wrong/)
  await field(page, "Password").fill(password)
  await page.keyboard.press("Enter")
  await expect(opened(page, "Budget")).toBeVisible()
  expect(page.url()).toBe(address)

  // It cannot lead to another site.
  await page.goto("/sign-in?project=//example.com")
  await expect(title(page, "Projects")).toBeVisible()
})

test("a server that takes long to answer hides no projects", async ({
  page,
  browser,
  baseURL,
  signIn,
}) => {
  await signIn(page, "ann")
  await createProject(page, "Slides")
  await page.goto("/")
  await expect(project(page, "Slides")).toBeVisible()
  // It is asked for its version first, and says nothing.
  await page.route("**/api/version", () => {})
  await page.reload()
  await expect(project(page, "Slides")).toBeVisible({ timeout: 8000 })

  const guest = await newPage(browser, baseURL)
  await guest.route("**/api/version", () => {})
  await guest.goto("/")
  await expect(guest.getByText("Asking the server")).toBeVisible()
  await expect(button(guest, "New project")).toBeVisible()
  await expect(guest.getByText("No projects yet")).toHaveCount(0)
  await guest.context().close()
})

test("invites someone, changes what they may do, and removes them", async ({
  page,
  browser,
  baseURL,
  signIn,
}) => {
  await signIn(page, "ann")
  await createProject(page, "Thesis")
  await share(page, "Thesis")
  const link = await createLink(page)

  // It has nothing for someone who is in the project, and stays for others.
  await page.goto(link)
  await expect(title(page, "You are already in “Thesis”")).toBeVisible()
  await expect(page.getByRole("main")).toContainText("Your roleOwner")
  await button(page, "Open project").click()
  await expect(opened(page, "Thesis")).toBeVisible()

  const ben = await newPage(browser, baseURL)
  let views = 0
  ben.on("request", (request) => {
    if (request.url().endsWith("/invitations/view")) views++
  })
  await ben.goto(link)
  await expect(title(ben, "Join “Thesis”")).toBeVisible()
  await expect(ben.getByRole("main")).toContainText(people.ann.name)
  await expect(ben).toHaveURL(`${baseURL}/invite`)
  await field(ben, "Name").fill(people.ben.name)
  await field(ben, "Email").fill(people.ben.email)
  await field(ben, "Password").fill(password)
  await button(ben, "Create account and join").click()
  await expect(opened(ben, "Thesis")).toBeVisible()
  // Joining uses the link up, so nothing asks about it after that.
  expect(views).toBe(1)
  await ben.goto("/")
  await expect(project(ben, "Thesis")).toContainText("Editor")
  const kept = await ben.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state])
  )
  expect(kept).not.toContain(link.split("#")[1])

  const dialog = await share(page, "Thesis")
  const role = dialog.getByRole("combobox", { name: "Role of Ben Example" })
  await role.click()
  await page.getByRole("option", { name: /^Viewer/ }).click()
  await expect(role).toContainText("Viewer")
  await ben.reload()
  await expect(project(ben, "Thesis")).toContainText("Viewer")

  // Whoever leaves may have an open link, so removing offers to revoke it.
  const open = dialog.getByRole("list", { name: "Open links" })
  const second = await createLink(page)
  await expect(open.getByRole("listitem")).toHaveCount(1)
  await button(dialog, "Remove Ben Example").click()
  const question = page.getByRole("alertdialog")
  await expect(
    question.getByRole("checkbox", { name: "Also revoke the open link" })
  ).toBeChecked()
  await button(question, "Remove").click()
  await expect(role).toHaveCount(0)
  await expect(open).toHaveCount(0)
  await expect(dialog.getByRole("heading", { name: "Members" })).toBeFocused()
  await ben.reload()
  await expect(ben.getByText("No projects yet")).toBeVisible()
  await expectDead(ben, link)
  await expectDead(ben, second)
  await ben.context().close()

  // What the page says to Ann is not for Ben, who signs in after her.
  await page.goto(await createLink(page))
  await expect(button(page, "Open project")).toBeVisible()
  await page.route("**/invitations/view", () => {})
  await signIn(page, "ben")
  await page.evaluate(() => dispatchEvent(new Event("focus")))
  await expect(page.getByText("Asking the server")).toBeVisible()
  await expect(button(page, "Open project")).toHaveCount(0)
})

test("a revoked link lets nobody in", async ({
  page,
  browser,
  baseURL,
  signIn,
}) => {
  await signIn(page, "ann")
  await createProject(page, "Lab report")
  const dialog = await share(page, "Lab report")
  await dialog.getByRole("combobox", { name: "Expires after" }).click()
  await page.getByRole("option", { name: "Never" }).click()
  const link = await createLink(page)
  await expect(dialog).toContainText("never expires")
  await button(page, /^Revoke/).click()
  await expect(button(page, /^Revoke/)).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Members" })).toBeFocused()
  const guest = await newPage(browser, baseURL)
  await expectDead(guest, link)
  await guest.context().close()
})

test("everything can be reached on a phone at 200 % zoom", async ({
  page,
  browser,
  baseURL,
  signIn,
}) => {
  await signIn(page, "ann")
  await createProject(page, "A project with quite a long name")
  // What a page of 390 px has left at this zoom.
  await page.setViewportSize({ width: 195, height: 422 })
  await page.goto("/")
  for (const name of ["Import", "New project"]) {
    await expect(button(page, name)).toBeInViewport({ ratio: 1 })
  }
  const dialog = await share(page, "A project with quite a long name")
  const link = await createLink(page)
  await expect(button(dialog, /^Revoke/)).toBeVisible()
  // Nothing sticks out of the dialog, or lies on something else in its row.
  const problemsOf = (dialog: Locator) =>
    dialog.evaluate((dialog) => {
      const { left, right } = dialog.getBoundingClientRect()
      const boxes = [
        ...dialog.querySelectorAll("button, input, h2, h3, label, p, span"),
      ].flatMap((element) => {
        const box = element.getBoundingClientRect()
        return box.width > 1 && box.height > 1 ? [{ element, box }] : []
      })
      const outside = boxes.filter(
        ({ box }) => box.left < left || box.right > right
      )
      const overlapping = [
        ...dialog.querySelectorAll('[role="listitem"]'),
      ].flatMap((row) => {
        const [content, actions] = ["item-content", "item-actions"].map(
          (slot) =>
            row.querySelector(`[data-slot="${slot}"]`)!.getBoundingClientRect()
        )
        const isBelow = actions!.top >= content!.bottom
        const isBeside = actions!.left >= content!.right
        // Room for a short word. More goes on the next line.
        const hasRoom = content!.width >= 64
        return (isBelow || isBeside) && hasRoom ? [] : [row]
      })
      const cut = [
        ...dialog.querySelectorAll('[data-slot="select-value"]'),
      ].filter((value) => value.scrollWidth > value.clientWidth)
      return [
        ...outside.map(({ element }) => element),
        ...overlapping,
        ...cut,
      ].map((element) => element.outerHTML.slice(0, 200))
    })
  expect(await problemsOf(dialog)).toEqual([])

  // Someone who cannot change anything sees the members in another way.
  const cem = await newPage(browser, baseURL)
  await cem.goto(link)
  await field(cem, "Name").fill("Cem Example")
  await field(cem, "Email").fill("cem@example.com")
  await field(cem, "Password").fill(password)
  await button(cem, "Create account and join").click()
  await expect(opened(cem, "A project with quite a long name")).toBeVisible()
  await cem.setViewportSize({ width: 195, height: 422 })
  await cem.goto("/")
  await choose(cem, /^Actions for/, "Members")
  const members = cem.getByRole("dialog")
  await expect(members.getByRole("listitem")).toHaveCount(2)
  expect(await problemsOf(members)).toEqual([])
  await cem.context().close()
  await share(page, "A project with quite a long name")
  await expect(button(dialog, "Remove Cem Example")).toBeVisible()
  expect(await problemsOf(dialog)).toEqual([])
})

test("the pages have no accessibility problems", async ({
  page,
  browser,
  baseURL,
  signIn,
}) => {
  const check = async (page: Page, what: string) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" })
      const problems = await findProblems(page)
      expect.soft(problems, `${what}, ${colorScheme}`).toEqual([])
    }
  }
  await signIn(page, "ann")
  await createProject(page, "Poster")
  await check(page, "a project")
  await share(page, "Poster")
  const link = await createLink(page)
  await check(page, "sharing")
  await page.goto("/")
  await expect(project(page, "Poster")).toBeVisible()
  await check(page, "the list")
  await choose(page, /account of/, "Account")
  await check(page, "the account")

  const guest = await newPage(browser, baseURL)
  await guest.goto(link)
  await expect(title(guest, /^Join/)).toBeVisible()
  await check(guest, "an invitation")
  await guest.goto("/sign-in")
  await button(guest, "Sign in").click()
  await expect(field(guest, "Email")).toBeFocused()
  await check(guest, "signing in")
  await guest.context().close()
})
