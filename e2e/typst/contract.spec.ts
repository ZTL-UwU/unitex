import { expect, test } from "./server.ts"

/**
 * Every case of the driver contract. The ones for optional methods are not
 * among them, because typst.ts has no jumps between source and page.
 */
const names = [
  "says what it can build",
  "builds a project",
  "reports an error and recovers from it",
  "builds the files as they were when compile was called",
  "repeats the owner's revision, whatever it is",
  "sends a full preview when asked",
  "finishes every page when given a viewport",
  "refuses a second compile during the first",
  "stops when cancelled, and builds again",
  "goes on after it was stopped in the middle",
  "exports a PDF of the latest compile",
  "closes during a compile, and only once",
  "has the optional methods it claims",
]

test("this list has every case of the contract", async ({ page }) => {
  expect(await page.evaluate(() => typstTest.contractNames())).toEqual(names)
})

for (const name of names) {
  test(name, async ({ page }) => {
    await page.evaluate((name) => typstTest.runContract(name), name)
    // No case leaves a worker behind.
    await expect.poll(() => page.workers().length).toBe(0)
  })
}
