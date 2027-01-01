import type { ProvidedTarget } from "@unitex/compiler-api"
import { chooseEngine } from "@unitex/compiler-api/choose-engine"
import { createFakeDriver } from "@unitex/compiler-api/fake"
import { projectPath, type LatexEngine } from "@unitex/project-model"
import { expect, test, vi } from "vitest"

import { engines } from "./engines.ts"

/** In place of a driver that builds the same. */
const driver = vi.hoisted(
  () => (id: string, engine: LatexEngine) => (): never => {
    const provides: ProvidedTarget[] = [
      { language: "latex", engine, texlive: "2026" },
    ]
    return createFakeDriver({ id, info: { provides } }) as never
  }
)
vi.mock("./load-texyon.ts", () => ({
  loadTexyon: async () => ({ createTexyonDriver: driver("texyon", "xelatex") }),
}))
vi.mock("./load-rtex.ts", () => ({
  loadRtex: async () => ({ createRtexDriver: driver("rtex", "lualatex") }),
}))
vi.mock("./load-tex.ts", () => ({
  loadTex: async () => ({ createTexDriver: driver("tex", "lualatex") }),
}))

const latex = engines.filter(({ driver }) => driver.language === "latex")
const automatic = { pdflatex: "texyon", xelatex: "texyon", lualatex: "rtex" }

test.each(Object.entries(automatic))(
  "a project for %s gets %s by itself",
  async (engine, id) => {
    const probed = await Promise.all(
      latex.map(async ({ driver, place }) => ({
        driver,
        place,
        probe: { ok: true as const, info: await driver.probe() },
      }))
    )
    for (const slot of ["live", "final"] as const) {
      const question = {
        requirement: {
          language: "latex" as const,
          engine: engine as LatexEngine,
          texlive: "2026",
          main: projectPath("main.tex"),
        },
        slot,
      }
      const { chosen, alternatives } = chooseEngine({
        ...question,
        engines: probed,
      })
      expect(chosen?.driver.id).toBe(id)
      expect(alternatives.map(({ driver }) => driver.id)).toContain("tex")
      // As if our own engine were not there.
      const others = probed.filter(({ driver }) => driver.id !== "tex")
      const before = chooseEngine({ ...question, engines: others })
      expect(before.chosen?.driver.id).toBe(id)
    }
  }
)
