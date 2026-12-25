import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { resolve } from "node:path"

import {
  createProject,
  drawing,
  replaceAll,
  status,
  waitForEditor,
} from "../app/app.ts"
import { packageOf } from "../typst/archives.ts"
import { expect, startUnitexServer, test as base } from "./server.ts"

/** The packages of TeX Live that the tests need, in one file. */
const texlive = resolve(
  import.meta.dirname,
  "../../packages/compiler-texyon/test/packages.ttb"
)

/** Plays the two sites that packages come from. */
async function startPackageSites() {
  const bundle = await readFile(texlive)
  const greet = packageOf("greet", "1.2.3", "#let greet(name) = [Hi, #name!]")
  const http = createServer((request, response) => {
    const part = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "")
    if (request.url === "/greet-1.2.3.tar.gz") return response.end(greet)
    if (request.url === "/texlive2026.ttb" && part) {
      const first = Number(part[1])
      const content = bundle.subarray(first, Number(part[2]) + 1)
      const last = first + content.length - 1
      response.writeHead(206, {
        "content-range": `bytes ${first}-${last}/${bundle.length}`,
      })
      return response.end(content)
    }
    return response.writeHead(404).end()
  })
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done))
  const { port } = http.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, close: () => http.close() }
}

// Nobody signs in here. `fixtures.ts` stops the browser from asking anyone but
// the server.
const test = base.extend({
  server: [
    // Playwright reads the fixtures a function needs from its first parameter.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, { parallelIndex }) => {
      const sites = await startPackageSites()
      const server = await startUnitexServer(4210 + parallelIndex, {
        UNITEX_TYPST_REGISTRY: sites.url,
        UNITEX_TEXYON_PACKAGES: sites.url,
      })
      await use(server)
      await server.stop()
      sites.close()
    },
    { scope: "worker" },
  ],
})

for (const { language, source } of [
  {
    language: "LaTeX",
    source:
      "\\documentclass{article}\n\\usepackage{fontspec}\n\\begin{document}\nText\n\\end{document}\n",
  },
  {
    language: "Typst",
    source: '#import "@preview/greet:1.2.3": greet\n#greet("Ada")\n',
  },
] as const) {
  test(`builds ${language} with a package that the server fetches`, async ({
    page,
  }) => {
    const answers: number[] = []
    page.context().on("response", (response) => {
      if (/-packages\//.test(response.url())) answers.push(response.status())
    })
    await createProject(page, "Package", language)
    await waitForEditor(page)
    await replaceAll(page, source)
    await expect(status(page, "Up to date")).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText("No problems")).toBeVisible()
    await expect(drawing(page)).toBeVisible()
    expect(answers.length).toBeGreaterThan(0)
    expect(answers.every((code) => code === 200 || code === 206)).toBe(true)
  })
}
