import AxeBuilder from "@axe-core/playwright"
import type { Page } from "@playwright/test"

export async function findProblems(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    // Lies invisible over the page that PDF.js draws.
    .exclude(".preview-text")
    // Splitters lie between the landmarks, and menus open outside of them.
    .disableRules("region")
    .analyze()
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ html }) => `${id}: ${html.slice(0, 200)}`)
  )
}
