import { localHistory } from "../history.ts"
import { test } from "./desktop.ts"

test("compares and restores a version on this computer", async ({ start }) => {
  const { page } = await start()
  await localHistory(page)
})
