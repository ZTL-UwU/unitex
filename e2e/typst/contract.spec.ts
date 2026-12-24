import { expect, test } from "./server.ts"

/** The cases are in packages/compiler-api/src/contract.ts. */
test("the driver keeps the contract", async ({ page }) => {
  test.slow()
  const names = await page.evaluate(() => typstTest.contractNames())
  expect(names.length).toBeGreaterThan(12)
  for (const name of names) {
    await test.step(name, async () => {
      await page.evaluate((name) => typstTest.runContract(name), name)
      // No case leaves a worker behind.
      await expect.poll(() => page.workers().length).toBe(0)
    })
  }
})
