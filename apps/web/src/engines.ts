import { lazyDriver, type AvailableEngine } from "@unitex/workspace"

import { loadRtex } from "./load-rtex.ts"
import { loadTex } from "./load-tex.ts"
import { loadTexyon } from "./load-texyon.ts"

/** These three are not in every build: see Licensing in docs/ARCHITECTURE.md. */
const texyon = (load: NonNullable<typeof loadTexyon>): AvailableEngine => ({
  name: "Texyon",
  place: "browser",
  driver: lazyDriver({ id: "texyon", language: "latex" }, async () => {
    const { createTexyonDriver, texyonBundleUrl } = await load()
    return createTexyonDriver({ bundleUrl: texyonBundleUrl })
  }),
})

const rtex = (load: NonNullable<typeof loadRtex>): AvailableEngine => ({
  name: "realtime-tex",
  place: "browser",
  driver: lazyDriver({ id: "rtex", language: "latex" }, async () => {
    const { createRtexDriver } = await load()
    return createRtexDriver({ texliveUrl: "/api/v1/texlive/" })
  }),
})

const tex = (load: NonNullable<typeof loadTex>): AvailableEngine => ({
  name: "unitex TeX",
  place: "browser",
  driver: lazyDriver({ id: "tex", language: "latex" }, async () => {
    const { createTexDriver } = await load()
    return createTexDriver({ texliveUrl: "/api/v1/texlive/" })
  }),
})

/**
 * The engines that run in the browser. Each loads when a project needs it. Of two
 * that build a project equally well, it gets the first.
 */
export const engines: readonly AvailableEngine[] = [
  {
    name: "Typst",
    place: "browser",
    driver: lazyDriver({ id: "typst-wasm", language: "typst" }, async () => {
      const { cjkFont, createTypstDriver, typstPackagesUrl } =
        await import("@unitex/compiler-typst")
      return createTypstDriver({
        packagesUrl: typstPackagesUrl,
        cjkFontUrls: [cjkFont.url],
      })
    }),
  },
  ...(loadTexyon ? [texyon(loadTexyon)] : []),
  ...(loadRtex ? [rtex(loadRtex)] : []),
  ...(loadTex ? [tex(loadTex)] : []),
]
