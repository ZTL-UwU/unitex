import type { Page, Route } from "@playwright/test"

import { archive, packageOf } from "./archives.ts"
import { expect, test } from "./server.ts"

const options = { packagesUrl: "/packages" }

/** Answers for the packages, and returns the names that were asked for. */
async function serve(
  page: Page,
  answer: (file: string, route: Route) => Promise<void> | void
) {
  const requests: string[] = []
  await page.route("**/packages/**", (route) => {
    const file = new URL(route.request().url()).pathname.slice(10)
    requests.push(file)
    return answer(file, route)
  })
  return requests
}

const archives: Record<string, Buffer> = {
  "shapes-1.2.0.tar.gz": archive({
    "typst.toml":
      '[package]\nname = "shapes"\nversion = "1.2.0"\nentrypoint = "src/lib.typ"\n',
    "src/lib.typ": '#import "/src/box.typ": box-of',
    "src/box.typ":
      '#import "@preview/tint:0.1.0": tint\n#let box-of(size) = rect(width: size, height: size, fill: tint)\n#let fail() = panic("no")',
  }),
  "tint-0.1.0.tar.gz": packageOf("tint", "0.1.0", "#let tint = black"),
}

const usesShapes =
  'Text\n#import "@preview/shapes:1.2.0": box-of\n#box-of(80pt)'

test("loads a package and what it imports, once", async ({ page }) => {
  const requests = await serve(page, (file, route) =>
    route.fulfill({ body: archives[file]! })
  )
  const open = (source: string) =>
    page.evaluate(
      async ({ source, options }) => {
        const driver = (globalThis.keptDriver ??=
          typstTest.createDriver(options))
        const session = await typstTest.open({ "main.typ": source }, driver)
        const first = await session.compile()
        const second = await session.compile()
        return { first, second, pages: await session.draw() }
      },
      { source, options }
    )
  const result = await open(usesShapes)
  expect(result.first.items).toEqual([])
  expect(result.first.last).toMatchObject({ type: "done", ok: true })
  expect(result.pages[0]!.ink).toBeGreaterThan(80 * 80 - 200)
  expect(requests).toEqual(["shapes-1.2.0.tar.gz", "tint-0.1.0.tar.gz"])
  // Going back to it takes no download. Neither does another worker.
  await page.unroute("**/packages/**")
  await page.route("**/packages/**", (route) => route.abort())
  expect((await open(usesShapes)).first.items).toEqual([])
})

test("an error in a package names the package", async ({ page }) => {
  await serve(page, (file, route) => route.fulfill({ body: archives[file]! }))
  const { items } = await page.evaluate(async (options) => {
    const source = '#import "@preview/shapes:1.2.0": box-of\n#box-of("x")'
    const session = await typstTest.open({ "main.typ": source }, options)
    return session.compile()
  }, options)
  expect(items).toMatchObject([
    {
      severity: "error",
      file: { in: "toolchain", name: "@preview/shapes:1.2.0/src/box.typ" },
      range: { line: 2 },
      hints: [expect.stringContaining("main.typ:2")],
    },
  ])
})

const problems: {
  what: string
  spec?: string
  answer?: (route: Route) => Promise<void>
  message: string
  asks?: boolean
  packagesUrl?: undefined
}[] = [
  {
    what: "an unknown package",
    answer: (route) => route.fulfill({ status: 404 }),
    message: "package not found: @preview/shapes:1.2.0",
  },
  {
    what: "no network",
    answer: (route) => route.abort(),
    message:
      "could not download @preview/shapes:1.2.0. Check your connection and compile again.",
  },
  {
    what: "a server error",
    answer: (route) => route.fulfill({ status: 502, body: "Bad gateway" }),
    message:
      "could not download @preview/shapes:1.2.0. Check your connection and compile again.",
  },
  {
    what: "a redirect",
    answer: (route) =>
      route.fulfill({
        status: 302,
        headers: { location: "/packages/tint-0.1.0.tar.gz" },
      }),
    message:
      "could not download @preview/shapes:1.2.0. Check your connection and compile again.",
  },
  {
    what: "a page instead of an archive",
    answer: (route) => route.fulfill({ body: "<!doctype html>" }),
    message: "the download of @preview/shapes:1.2.0 is damaged",
  },
  {
    what: "an archive over 32 MiB",
    answer: (route) => route.fulfill({ body: Buffer.alloc(2 ** 25 + 1) }),
    message: "@preview/shapes:1.2.0 is too large for the browser",
  },
  {
    what: "another namespace",
    spec: "@local/shapes:1.2.0",
    message:
      "cannot load @local/shapes:1.2.0. The browser only has packages from @preview.",
    asks: false,
  },
  {
    what: "no registry",
    packagesUrl: undefined,
    message:
      "cannot load @preview/shapes:1.2.0. The browser only has packages from @preview.",
    asks: false,
  },
]

for (const problem of problems) {
  const { what, spec = "@preview/shapes:1.2.0", answer, message } = problem
  test(`${what} is an error at the import`, async ({ page }) => {
    const requests = await serve(page, (_, route) => answer!(route))
    const builds = await page.evaluate(
      async ({ source, options }) => {
        const session = await typstTest.open({ "main.typ": source }, options)
        return [await session.compile(), await session.compile()]
      },
      {
        source: `Text\n#import "${spec}": box-of`,
        options: "packagesUrl" in problem ? {} : options,
      }
    )
    for (const { last, items } of builds) {
      expect(last).toMatchObject({ type: "done", ok: false })
      expect(items).toMatchObject([
        {
          severity: "error",
          message,
          file: { in: "project", path: "main.typ" },
          range: { line: 2, column: 9 },
          missing: { kind: "package", name: spec },
        },
      ])
    }
    expect(requests).toHaveLength(problem.asks === false ? 0 : 1)
  })
}

test("refuses to load anything from another site", async ({ page }) => {
  const reasons = await page.evaluate(() =>
    [
      { packagesUrl: "https://packages.example/preview" },
      { packagesUrl: "//packages.example" },
      { cjkFontUrls: ["/fonts/cjk.ttc", "data:font/otf;base64,AAAA"] },
    ].map((options) => {
      try {
        typstTest.createDriver(options)
        return "accepted"
      } catch (error) {
        return (error as { data: { reason: string } }).data.reason
      }
    })
  )
  expect(reasons).toEqual(["usage", "usage", "usage"])
})

test("does not wait for a server that never answers", async ({ page }) => {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  await serve(page, async (file, route) => {
    await released
    await route.fulfill({ body: archives[file]! })
  })
  const first = await page.evaluate(
    async ({ source, options }) => {
      const session = await typstTest.open({ "main.typ": source }, options, {
        timeoutMs: 3000,
      })
      globalThis.keptSession = session
      return session.compile()
    },
    { source: usesShapes, options }
  )
  expect(first.items).toMatchObject([
    {
      message:
        "@preview/shapes:1.2.0 is still downloading. Compile again in a moment.",
    },
  ])
  expect(first.last).toMatchObject({ type: "done", ok: false })

  // The download went on.
  release()
  await expect
    .poll(() =>
      page.evaluate(async () => (await keptSession!.compile()).items.length)
    )
    .toBe(0)
})

test("stops after 100 packages that import each other", async ({ page }) => {
  const requests = await serve(page, (file, route) => {
    const number = Number(/\d+/.exec(file)![0])
    const next = `#import "@preview/chain${number + 1}:1.0.0"`
    return route.fulfill({ body: packageOf(`chain${number}`, "1.0.0", next) })
  })
  const { last, items } = await page.evaluate(async (options) => {
    const source = '#import "@preview/chain1:1.0.0"'
    const session = await typstTest.open({ "main.typ": source }, options)
    return session.compile()
  }, options)
  expect(last).toMatchObject({ type: "done", ok: false })
  expect(items[0]!.message).toBe(
    "could not load @preview/chain101:1.0.0. This project uses too many packages."
  )
  expect(requests).toHaveLength(100)
})
