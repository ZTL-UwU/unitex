import AxeBuilder from "@axe-core/playwright"
import type { Page } from "@playwright/test"

/** `isDesktop`: Electron opens no second page, which axe otherwise wants. */
export async function findProblems(page: Page, { isDesktop = false } = {}) {
  const { violations } = await new AxeBuilder({ page })
    .setLegacyMode(isDesktop)
    // Lies invisible over the page that PDF.js draws.
    .exclude(".preview-text")
    // Splitters lie between the landmarks, and menus open outside of them.
    .disableRules("region")
    .analyze()
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ html }) => `${id}: ${html.slice(0, 200)}`)
  )
}
