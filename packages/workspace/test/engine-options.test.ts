import { english as text } from "@unitex/app-ui"
import type { EngineChoice } from "@unitex/compiler-api/choose-engine"
import { createFakeDriver } from "@unitex/compiler-api/fake"
import { expect, test } from "vitest"

import { engineOptions } from "../src/window/engine-options.ts"

type Unavailable = EngineChoice["unavailable"][number]
const whyNot = (
  place: Unavailable["place"],
  reason: Unavailable["reason"],
  missing: Unavailable["missing"] = []
) => {
  const driver = createFakeDriver({ id: "one" })
  const unavailable = [{ id: "one", place, reason, missing }]
  const [option] = engineOptions(
    [{ name: "One", driver, place }],
    { chosen: null, alternatives: [], problem: "none", unavailable },
    text
  )
  return option!.unavailable
}

test("says what the chosen one turned out to lack", async () => {
  const driver = createFakeDriver({ id: "one" })
  const missing = [{ kind: "toolchain" as const, name: "Its format" }]
  const info = await driver.probe()
  const chosen = { driver, place: "browser" as const, info, mismatch: null }
  const [option, ...others] = engineOptions(
    [{ name: "One", driver, place: "browser" }],
    {
      chosen,
      alternatives: [],
      problem: null,
      unavailable: [
        { id: "one", place: "browser", reason: "missing", missing },
      ],
    },
    text
  )
  expect(option!.unavailable).toBe("Its format is not on the server")
  expect(others).toEqual([])
})

test("says what the server lacks for an engine in the browser", () => {
  const texlive = { kind: "toolchain" as const, name: "TeX Live" }
  expect(whyNot("browser", "missing", [texlive])).toBe(
    "TeX Live is not on the server"
  )
  expect(whyNot("local", "missing", [texlive])).toBe("Not installed")
  expect(whyNot("browser", "failed")).toBe("Did not start")
})
