import { expect, test } from "vitest"

import multiUser from "../e2e/multi-user/playwright.config.ts"
import playwright from "../playwright.config.ts"
import { testPlan } from "./test-plan.ts"

test("ci.yml and multi-user.yml run every Playwright project", () => {
  // They name them. Add a new one there too, then here.
  const namesOf = ({ projects }: typeof playwright) =>
    projects?.map(({ name }) => name)
  expect(namesOf(playwright)).toEqual(["chromium", "desktop"])
  expect(namesOf(multiUser)).toEqual(["shared", "exclusive"])
})

test("docs alone need only common checks", () => {
  expect(testPlan(["docs/ARCHITECTURE.md"])).toMatchObject({
    units: [],
    browsers: [],
    multi: false,
    folder: false,
    server: false,
    rtex: false,
    tex: false,
  })
})

test.each([
  ["ui", "app-ui"],
  ["compiler-typst", "language-typst"],
])(
  "a change to %s reaches both shells via workspace consumers",
  (name, user) => {
    const plan = testPlan([`packages/${name}/src/index.ts`])
    expect(plan.units).toEqual(
      expect.arrayContaining([
        `packages/${name}/`,
        `packages/${user}/`,
        "packages/workspace/",
        "apps/web/",
        "apps/desktop/",
        "apps/server/",
      ])
    )
    expect(plan).toMatchObject({
      web: true,
      desktop: true,
      multi: true,
      server: true,
      rtex: false,
      tex: false,
      folder: false,
    })
    expect(plan.units).not.toContain("packages/compiler-texyon/")
  }
)

test("both shells exercise the server, unrelated web specs stay out", () => {
  expect(testPlan(["apps/server/src/main.ts"])).toMatchObject({
    units: ["apps/server/"],
    browsers: ["server", "desktop"],
    server: true,
    multi: true,
  })
})

test("project model changes reach both engines and folder races", () => {
  const plan = testPlan(["packages/project-model/src/path.ts"])
  expect(plan).toMatchObject({
    full: false,
    rtex: true,
    tex: true,
    folder: true,
    server: true,
    multi: true,
    desktop: true,
    web: true,
  })
  expect(plan.units).toContain("packages/compiler-texyon/")
  expect(plan.units).not.toContain("packages/monaco-yjs/")
})

test("a desktop-only change skips web, database and multi-user tests", () => {
  expect(
    testPlan(["apps/desktop/src/main/address.ts", "docs/README.md"])
  ).toMatchObject({
    units: ["apps/desktop/"],
    browsers: ["desktop"],
    server: false,
    multi: false,
  })
})

test.each([
  "bun.lock",
  "package.json",
  "bunfig.toml",
  "packages/ui/package.json",
  ".github/workflows/ci.yml",
  "tooling/notices.ts",
  "e2e/fixtures.ts",
  "packages/gone/src/file.ts",
  "unknown",
])("even with a known change, %s forces a full run", (path) => {
  const all = testPlan(null)
  expect(all).toMatchObject({
    full: true,
    server: true,
    multi: true,
    folder: true,
    rtex: true,
    tex: true,
    web: true,
    desktop: true,
  })
  expect(testPlan(["packages/ui/src/index.ts", path])).toEqual(all)
})
