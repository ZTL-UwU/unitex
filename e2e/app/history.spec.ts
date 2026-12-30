import { test } from "../fixtures.ts"
import { localHistory } from "../history.ts"

test("compares and restores a version in this browser", async ({ page }) => {
  await page.goto("/")
  await localHistory(page)
})
