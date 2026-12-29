import { expect, test as base } from "vitest"
import { Workbench, type DrawnPages } from "./setup.ts"

/** Tests run at the same time, so each one closes its own sessions. */
export const test = base.extend<{ open: typeof Workbench.open }>({
  open: async ({}, use) => {
    const benches: Workbench[] = []
    await use(async (files, options) => {
      const bench = await Workbench.open(files, options)
      benches.push(bench)
      return bench
    })
    await Promise.all(benches.map(({ session }) => session.close()))
  },
})

export const done = (ok: boolean) =>
  expect.objectContaining({ type: "done", ok })
export const lastPage = (previews: DrawnPages[]) =>
  previews.flatMap(({ pages }) => pages).at(-1)!
