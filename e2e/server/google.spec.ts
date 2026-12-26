import { expect, test as base } from "../fixtures.ts"
import { startProvider } from "./oidc.ts"
import { people, startUnitexServer, type UnitexServer } from "./server.ts"

const test = base.extend<{
  server: UnitexServer
  provider: Awaited<ReturnType<typeof startProvider>>
}>({
  provider: async ({}, use) => {
    const provider = await startProvider(people.ann)
    await use(provider)
    await provider.stop()
  },
  server: async ({ provider }, use, { parallelIndex }) => {
    const server = await startUnitexServer(4210 + parallelIndex, {
      ...provider.settings,
      ...provider.google,
      UNITEX_SIGN_UP: "oidc",
    })
    await use(server)
    await server.stop()
  },
  baseURL: ({ server }, use) => use(server.url),
})

test("Google signs in through the browser alongside the server’s provider", async ({
  page,
  server,
  provider,
}) => {
  const google = page.getByRole("button", { name: "Continue with Google" })
  const callbacks: string[] = []
  // Only this local authorization page may take the browser off the server.
  await page.route(`${provider.issuer}/authorize?*`, async (route) => {
    const url = new URL(route.request().url())
    callbacks.push(url.searchParams.get("redirect_uri")!)
    await route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) })
  })
  const response = await page.goto("/sign-in")
  expect(response?.headers()["content-security-policy"]).toContain(
    "form-action 'none'"
  )
  await expect(page.getByRole("button", { name: /^Continue with/ })).toHaveText(
    ["Continue with Google", "Continue with Lab"]
  )
  await google.click()
  await expect(page.getByLabel("Setup code")).toBeFocused()
  expect(callbacks).toHaveLength(0)
  await page.getByLabel("Setup code").fill(server.setupCode)
  await google.click()
  const account = page.getByRole("button", { name: /account of Ann Example/ })
  await expect(account).toBeVisible()
  expect(callbacks).toEqual([`${server.url}/api/v1/auth/callback/google`])
  await account.click()
  await page.getByRole("menuitem", { name: "Sign out" }).click()
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByText(/Continue with Lab to get one/)).toBeVisible()
  // The two providers return the same email and subject.
  await page.getByRole("button", { name: "Continue with Lab" }).click()
  await expect(page.getByRole("alert")).toContainText(
    "Sign in the way you created it"
  )
  await google.click()
  await expect(account).toBeVisible()
  expect(callbacks).toEqual(
    ["google", "oidc", "google"].map(
      (id) => `${server.url}/api/v1/auth/callback/${id}`
    )
  )
  await account.click()
  await page.getByRole("menuitem", { name: "Account", exact: true }).click()
  await expect(page.getByRole("dialog")).toContainText("Google or Lab")
})

test("a sign-in that Google's answer does not fit says so", async ({
  page,
}) => {
  await page.goto("/api/v1/auth/callback/google?code=1&state=expired")
  await expect(page).toHaveURL(/\/sign-in\?/)
  await expect(page.getByRole("alert")).toContainText("Google")
})
