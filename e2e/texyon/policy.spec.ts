import { expect, test } from "./server.ts"

const isPackages = ({ path }: { path: string }) =>
  path === "/texyon/packages.ttb"
const text = (body: string, preamble = "") =>
  `\\documentclass{article}${preamble}\\begin{document}${body}\\end{document}`

test("loads each file once, from our own origin", async ({
  page,
  pageErrors,
  texyonServer,
}) => {
  const { requests } = texyonServer
  /** What was asked for since the last time, without what a build names it. */
  const loaded = () =>
    requests
      .splice(0)
      .map(({ path }) =>
        path.replace(/^.*\//, "").replace(/-[\w-]{8}(\.[\w.]+)$/, "$1")
      )
      .sort()
  // Nothing but the page's script until someone opens a project.
  expect(loaded()).not.toContainEqual(
    expect.stringMatching(/texyon-|wasm|bibtex|\.ttb/)
  )

  await page.evaluate(
    async (files) => {
      globalThis.texyonSession = await texyonTest.open(files)
      await texyonSession!.compile()
    },
    { "main.tex": text("A") }
  )
  const first = loaded()
  for (const name of [
    "texyon-worker.js",
    "texyon-engine.js",
    "texyon_wasm.wasm",
    "texyon-pack.tar.gz",
  ]) {
    expect(first.filter((path) => path === name)).toHaveLength(1)
  }
  expect(first).not.toContain("bibtex.wasm")
  expect(first).not.toContainEqual(expect.stringContaining(".bst"))

  const { items } = await page.evaluate(
    async (files) => {
      await texyonSession!.update(files)
      return texyonSession!.compile()
    },
    {
      "main.tex": text(
        "\\cite{a}\\bibliographystyle{plain}\\bibliography{refs}",
        "\\usepackage{makeidx}"
      ),
      "refs.bib": "@book{a, title={T}, author={A}, publisher={P}, year=2020}",
    }
  )
  expect(items).toEqual([])
  const second = loaded()
  expect(second.filter((path) => path !== "packages.ttb")).toEqual([
    "bibtex.wasm",
    "plain.bst",
  ])
  expect(second).toContain("packages.ttb")

  await page.evaluate(async () => {
    await texyonSession!.compile()
    await texyonSession!.exportPdf()
  })
  expect(loaded()).toEqual([])
  expect(pageErrors).toEqual([])
})

test("lets the workers read nothing but their files", async ({
  page,
  texyonServer,
}) => {
  texyonServer.requests.length = 0
  await page.evaluate(
    async (files) => {
      globalThis.texyonSession = await texyonTest.open(files)
    },
    { "main.tex": text("A") }
  )
  // The engine loads the index of the packages by itself.
  await expect
    .poll(() => texyonServer.requests.filter(isPackages).length)
    .toBeGreaterThan(1)
  const workers = page.workers()
  expect(workers.map((worker) => worker.url())).toEqual([
    expect.stringMatching(/\/texyon-worker-/),
    expect.stringMatching(/\/texyon-engine-/),
  ])
  texyonServer.requests.length = 0
  for (const worker of workers) {
    const result = await worker.evaluate(async () => {
      const attempt = async (work: () => unknown) => {
        try {
          await work()
          return "allowed"
        } catch {
          return "blocked"
        }
      }
      const { origin } = location
      const socket = () =>
        new Promise((resolve, reject) => {
          const socket = new WebSocket(origin.replace("http", "ws"))
          socket.onopen = resolve
          socket.onerror = reject
        })
      return {
        api: await attempt(() => fetch(`${origin}/api/projects`)),
        page: await attempt(() => fetch(origin)),
        elsewhere: await attempt(() => fetch("https://example.com/")),
        socket: await attempt(socket),
        eval: await attempt(() => new Function("return 1")()),
        packages: await attempt(() => fetch(`${origin}/texyon/packages.ttb`)),
      }
    })
    expect(result).toEqual({
      api: "blocked",
      page: "blocked",
      elsewhere: "blocked",
      socket: "blocked",
      eval: "blocked",
      packages: "allowed",
    })
  }
  expect(texyonServer.requests.map(({ path }) => path)).toEqual([
    "/texyon/packages.ttb",
    "/texyon/packages.ttb",
  ])
})

test("says which package cannot be had, and why", async ({
  page,
  texyonServer,
}) => {
  const build = (options: { bundleUrl?: null }, name: string) =>
    page.evaluate(
      async ({ files, options }) => {
        const session = await texyonTest.open(files, options)
        const { items, last } = await session.compile()
        await session.close()
        return { last, first: items.find(({ missing }) => missing) }
      },
      { files: { "main.tex": text("A", `\\usepackage{${name}}`) }, options }
    )

  const unknown = await build({}, "nosuchpackage")
  const none = await build({ bundleUrl: null }, "makeidx")
  texyonServer.hasPackages = false
  const unreachable = await build({}, "makeidx").finally(
    () => (texyonServer.hasPackages = true)
  )
  for (const { last } of [unknown, none, unreachable]) {
    expect(last).toMatchObject({ type: "done", ok: false })
  }
  expect(unknown.first).toMatchObject({
    message: "LaTeX Error: File `nosuchpackage.sty' not found",
    missing: { kind: "package", name: "nosuchpackage.sty" },
  })
  expect(none.first!.missing).toEqual({ kind: "package", name: "makeidx.sty" })
  expect(unreachable.first!.missing).toEqual({
    kind: "package",
    name: "makeidx.sty",
  })
  // Three different reasons.
  const hints = [unknown, none, unreachable].map(({ first }) => first!.hints[0])
  expect(new Set(hints).size).toBe(3)
})
