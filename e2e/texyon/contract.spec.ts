import { expect, test } from "./server.ts"

/** Every case of the driver contract. All of them apply to Texyon. */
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
  "jumps from the source to a page and back",
  "lists the commands of the document",
  "draws pages at another scale",
  "prepares for typing without a visible effect",
]

test("this list has every case of the contract", async ({ page }) => {
  expect(await page.evaluate(() => texyonTest.contractNames())).toEqual(names)
})

for (const name of names) {
  test(name, async ({ page }) => {
    await page.evaluate((name) => texyonTest.runContract(name), name)
    // No case leaves a worker behind.
    await expect.poll(() => page.workers().length).toBe(0)
  })
}
