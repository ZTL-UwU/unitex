import type { Page } from "@playwright/test"

/** Chooses from the menu bar, or from the one menu that phones have instead. */
export async function fromMenu(
  page: Page,
  menu: "File" | "View" | "Help",
  item: string
) {
  const banner = page.getByRole("banner")
  // The desktop app's window has no size that Playwright knows. It is wide.
  const isPhone = (page.viewportSize()?.width ?? Infinity) < 640
  await (
    isPhone
      ? banner.getByRole("button", { name: "More", exact: true })
      : banner.getByRole("menuitem", { name: menu })
  ).click()
  await page.getByRole("menu").getByText(item, { exact: true }).click()
}
