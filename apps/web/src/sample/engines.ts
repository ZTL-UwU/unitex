import type { CompilerDriver, EngineInfo } from "@unitex/compiler-api"
import type { AvailableEngine } from "@unitex/workspace"

import { engines as real } from "../engines.ts"

/**
 * What end-to-end tests have in place of `src/engines.ts`: the real Typst, and
 * the fake driver for LaTeX, which is fast and can fail when asked. A test can
 * ask for other engines through `localStorage`, before the page loads.
 */
type Setup =
  | "exact"
  /** Those of the app. */
  | "real"
  /** The same, in a build without the engines for LuaLaTeX. */
  | "texyon"
  | "approximate"
  /** Two that build it. */
  | "several"
  | "not-installed"
  | "broken"

const setup = (localStorage.getItem("sample-engines") ?? "exact") as Setup

const exact: Partial<EngineInfo> = {
  provides: [{ language: "latex", engine: "lualatex", texlive: "2026" }],
}
const toolchain = { kind: "toolchain", name: "latexmk" } as const

async function fake(id: string, info: Partial<EngineInfo>) {
  const { createFakeDriver } = await import("@unitex/compiler-api/fake")
  return createFakeDriver({ id, info })
}

function lazy(id: string, info: Partial<EngineInfo>): CompilerDriver {
  const driver = fake(id, info)
  return {
    id,
    language: "latex",
    probe: async () => {
      if (setup === "broken") throw new Error("It does not start")
      return (await driver).probe()
    },
    open: async (project, options) => (await driver).open(project, options),
  }
}

const texyon: AvailableEngine = {
  name: "Texyon",
  place: "browser",
  driver: lazy("texyon", {
    name: "Texyon",
    ...(setup === "approximate" || setup === "several" ? {} : exact),
  }),
}
const latexmk: AvailableEngine = {
  name: "TeX Live",
  place: "local",
  driver: lazy("latexmk", {
    ...exact,
    name: "TeX Live",
    missing: setup === "not-installed" ? [toolchain] : [],
  }),
}

const fakes = [
  ...(setup === "not-installed" ? [] : [texyon]),
  ...(setup === "several" || setup === "not-installed" ? [latexmk] : []),
]

export const engines: readonly AvailableEngine[] =
  setup === "real"
    ? real
    : setup === "texyon"
      ? real.filter(({ driver }) => !["rtex", "tex"].includes(driver.id))
      : [...real.filter(({ driver }) => driver.language === "typst"), ...fakes]
