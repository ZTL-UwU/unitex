import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

import { cjkFont, typstPackagesUrl } from "@unitex/compiler-typst/policy"
import { texyonBundleUrl } from "@unitex/compiler-texyon/policy"
import type { BrowserContext } from "@playwright/test"

import { packageOf } from "./typst/archives.ts"

/** The packages of TeX Live that the tests need, in one file. */
const texlive = resolve(
  import.meta.dirname,
  "../packages/compiler-texyon/test/packages.ttb"
)
const greet = packageOf(
  "greet",
  "1.2.3",
  "#let greet(name) = [Welcome, #name!]"
)

/** A font, but not the one that the app expects. */
const otherFont = resolve(import.meta.dirname, "typst/cjk-subset.ttc")

/**
 * Plays the sites that the engines get packages from: one package of Typst's,
 * and some of TeX Live's. Returns a list of the addresses that were asked for.
 * It has to come after the fixture that blocks other sites.
 */
export async function playPackageSites(
  context: BrowserContext
): Promise<string[]> {
  const bundle = await readFile(texlive)
  const font = await readFile(otherFont)
  const requests: string[] = []
  const headers = { "access-control-allow-origin": "*" }
  await context.route(
    ({ href }) =>
      href.startsWith(typstPackagesUrl) ||
      href === cjkFont.url ||
      href === texyonBundleUrl,
    async (route) => {
      const request = route.request()
      const url = request.url()
      requests.push(url)
      if (url === `${typstPackagesUrl}greet-1.2.3.tar.gz`) {
        return route.fulfill({ headers, body: greet })
      }
      if (url === cjkFont.url) return route.fulfill({ headers, body: font })
      const range = (await request.allHeaders()).range ?? ""
      const part = /^bytes=(\d+)-(\d+)$/.exec(range)
      if (url !== texyonBundleUrl || !part) {
        return route.fulfill({ status: 404, headers })
      }
      const first = Number(part[1])
      const body = bundle.subarray(first, Number(part[2]) + 1)
      const last = first + body.length - 1
      return route.fulfill({
        status: 206,
        headers: {
          ...headers,
          "content-range": `bytes ${first}-${last}/${bundle.length}`,
        },
        body,
      })
    }
  )
  return requests
}
