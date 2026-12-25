import type { Page } from "@playwright/test"

import { password, people, type UnitexServer } from "../server/server.ts"
import { expect } from "./desktop.ts"

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name })
export const field = (page: Page, name: string) =>
  page.getByRole("textbox", { name, exact: true })
export const servers = (page: Page) =>
  page.getByRole("region", { name: "Servers" })
/** In the list of projects. */
export const project = (page: Page, text: string) =>
  page
    .getByRole("list", { name: "Projects" })
    .getByRole("listitem")
    .filter({ hasText: text })
export const hostOf = ({ url }: UnitexServer) => new URL(url).host
export const goHome = async (page: Page) => {
  await page.getByRole("button", { name: "All projects" }).click()
  await expect(servers(page)).toBeVisible()
}
export const act = async (page: Page, on: string | RegExp, item: string) => {
  await button(page, on).click()
  await page.getByRole("menuitem", { name: item }).click()
}

export async function addServer(page: Page, address: string) {
  await button(page, "Add a server").click()
  const dialog = page.getByRole("dialog", { name: "Add a server" })
  await field(page, "Address").fill(address)
  await dialog.getByRole("button", { name: "Add" }).click()
  return dialog
}

/** Adds a server on which nobody has an account, and creates the first. */
export async function join(
  page: Page,
  server: UnitexServer,
  person: keyof typeof people
) {
  await addServer(page, server.url)
  await field(page, "Setup code").fill(server.setupCode)
  await field(page, "Name").fill(people[person].name)
  await field(page, "Email").fill(people[person].email)
  await field(page, "Password").fill(password)
  await button(page, "Create account").click()
  await expect(servers(page)).toContainText(
    `Signed in as ${people[person].email}`
  )
}
