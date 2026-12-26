import { lazyDriver, type AvailableEngine } from "@unitex/workspace"

import { loadRtex } from "./load-rtex.ts"
import { loadTexyon } from "./load-texyon.ts"

/** These two are not in every build: see Licensing in docs/ARCHITECTURE.md. */
const texyon = (load: NonNullable<typeof loadTexyon>): AvailableEngine => ({
  name: "Texyon",
  place: "browser",
  driver: lazyDriver({ id: "texyon", language: "latex" }, async () => {
    const { createTexyonDriver } = await load()
    return createTexyonDriver({
      bundleUrl: "/texlive-packages/texlive2026.ttb",
    })
  }),
})

const rtex = (load: NonNullable<typeof loadRtex>): AvailableEngine => ({
  name: "realtime-tex",
  place: "browser",
  isExperimental: true,
  driver: lazyDriver({ id: "rtex", language: "latex" }, async () => {
    const { createRtexDriver } = await load()
    return createRtexDriver({ texliveUrl: "/api/v1/texlive/" })
  }),
})

/** The engines that run in the browser. Each loads when a project needs it. */
export const engines: readonly AvailableEngine[] = [
  {
    name: "Typst",
    place: "browser",
    driver: lazyDriver({ id: "typst-wasm", language: "typst" }, async () => {
      const { createTypstDriver } = await import("@unitex/compiler-typst")
      return createTypstDriver({
        packagesUrl: "/typst-packages/",
        cjkFontUrls: ["/typst-fonts/NotoSansCJKsc-Regular.otf"],
      })
    }),
  },
  ...(loadTexyon ? [texyon(loadTexyon)] : []),
  ...(loadRtex ? [rtex(loadRtex)] : []),
]
