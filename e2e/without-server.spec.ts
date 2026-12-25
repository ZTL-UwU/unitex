import type { Page } from "@playwright/test"

import { expect, test } from "./fixtures.ts"

async function createProject(page: Page) {
  await page.getByRole("button", { name: "New project" }).click()
  // Nobody is asked where a project goes if there is only one place.
  await expect(page.getByText("Where", { exact: true })).toHaveCount(0)
  await page.getByRole("textbox", { name: "Name" }).fill("Notes")
  await page.getByRole("button", { name: "Create" }).click()
  await expect(page).toHaveURL(/\/projects\/[\w-]{36}$/)
}

test("plain files ask nobody to sign in", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByText("No projects yet")).toBeVisible()
  await expect(page.getByRole("button", { name: /sign in/i })).toHaveCount(0)
  await createProject(page)
  await page.goto("/sign-in")
  await expect(page.getByText("There is nothing at this address")).toBeVisible()
})

for (const [what, answer, message] of [
  ["cannot be reached", null, "The server cannot be reached"],
  [
    "is newer than the app",
    {
      product: "unitex",
      release: "9.0.0",
      api: { min: 9, max: 9 },
    },
    "This page is older than the server",
  ],
] as const) {
  test(`projects here still open when the server ${what}`, async ({ page }) => {
    await page.route("**/api/version", (route) =>
      answer ? route.fulfill({ json: answer }) : route.abort()
    )
    await page.goto("/")
    await expect(page.getByText(message)).toBeVisible()
    await createProject(page)
    await page.goto("/sign-in")
    await expect(page.getByRole("alert")).toContainText(message)
  })
}
