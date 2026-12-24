import type { Requirement } from "@unitex/project-model"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import {
  chooseEngine,
  probeEngine,
  type Engine,
  type EngineChoice,
  type EngineOffer,
  type EnginePlace,
} from "../src/choose-engine.ts"
import { createFakeDriver } from "../src/fake.ts"
import type { EngineInfo, ProvidedTarget } from "../src/index.ts"
import { latexProject, typstProject } from "./samples.ts"

const latex = latexProject().requirement
const typst = typstProject().requirement

const pdflatex = (texlive: string | null): ProvidedTarget => ({
  language: "latex",
  engine: "pdflatex",
  texlive,
})
const xelatex: ProvidedTarget = {
  language: "latex",
  engine: "xelatex",
  texlive: "2026",
}
const exact = [pdflatex("2026")]
const inexact = [xelatex]

/** `id` is its place unless given. */
async function engine(
  place: EnginePlace,
  provides: ProvidedTarget[],
  { id = place as string, ...info }: Partial<EngineInfo> & { id?: string } = {}
): Promise<Engine> {
  const language = provides[0]?.language ?? "latex"
  const options = { id, language, info: { provides, ...info } }
  return probeEngine(createFakeDriver(options), place)
}

const name = (offer: EngineOffer | null) =>
  offer && `${offer.driver.id}${offer.mismatch ? " approximate" : ""}`
const names = ({ chosen, alternatives }: EngineChoice) =>
  [chosen, ...alternatives].map(name)

describe("live preview order", () => {
  const slot = "live"
  const all = async (provides = exact) => [
    await engine("server", provides),
    await engine("local", provides),
    await engine("browser", provides),
  ]

  test("1. the user's override", async () => {
    const engines = await all()
    const override = { id: "server", place: "server" } as const
    const choice = chooseEngine({ requirement: latex, slot, engines, override })
    expect(names(choice)).toEqual(["server", "browser", "local"])
    expect(choice.problem).toBeNull()
  })

  test("2. browser", async () => {
    const engines = await all()
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["browser", "local", "server"])
  })

  test("2. browser, even if only approximate", async () => {
    const engines = [
      await engine("server", exact),
      await engine("local", exact),
      await engine("browser", inexact),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["browser approximate", "local", "server"])
  })

  test("3. local toolchain", async () => {
    const engines = (await all()).filter(({ place }) => place !== "browser")
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["local", "server"])
  })

  test("4. server", async () => {
    const engines = [await engine("server", exact)]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["server"])
  })
})

describe("final build order", () => {
  const slot = "final"

  test("1. the user's override, even if only approximate", async () => {
    const engines = [
      await engine("local", exact),
      await engine("browser", inexact),
    ]
    const override = { id: "browser", place: "browser" } as const
    const choice = chooseEngine({ requirement: latex, slot, engines, override })
    expect(names(choice)).toEqual(["browser approximate", "local"])
  })

  test("2. matching local toolchain", async () => {
    const engines = [
      await engine("server", exact),
      await engine("browser", exact),
      await engine("local", exact),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["local", "browser", "server"])
  })

  test("3. matching browser engine, before a local one that does not match", async () => {
    const engines = [
      await engine("server", exact),
      await engine("local", [pdflatex("2025")]),
      await engine("browser", exact),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["browser", "server", "local approximate"])
  })

  test("4. server, before all that do not match", async () => {
    const engines = [
      await engine("browser", inexact),
      await engine("local", inexact),
      await engine("server", exact),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual([
      "server",
      "local approximate",
      "browser approximate",
    ])
  })

  test("nothing matches: offers what there is as approximate", async () => {
    const engines = [
      await engine("browser", inexact),
      await engine("local", inexact),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["local approximate", "browser approximate"])
    engines.push(await engine("server", inexact))
    const withServer = chooseEngine({ requirement: latex, slot, engines })
    expect(names(withServer)[0]).toBe("server approximate")
  })
})

describe.each(["live", "final"] as const)("for a %s build", (slot) => {
  test("within one place, exact comes first, then the given order", async () => {
    const engines = [
      await engine("local", inexact, { id: "a" }),
      await engine("local", exact, { id: "b" }),
      await engine("local", exact, { id: "c" }),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["b", "c", "a approximate"])
  })

  test("there is no engine at all", () => {
    expect(chooseEngine({ requirement: latex, slot, engines: [] })).toEqual({
      chosen: null,
      problem: "none",
      alternatives: [],
      unavailable: [],
    })
  })

  test("engines for the other language do not count", async () => {
    const engines = [
      await engine("browser", [{ language: "typst", version: "0.14.2" }]),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(choice).toMatchObject({ problem: "none", unavailable: [] })
    const other = chooseEngine({ requirement: typst, slot, engines })
    expect(names(other)).toEqual(["browser"])
  })

  test("an override that is not available is not replaced silently", async () => {
    const engines = [await engine("browser", exact)]
    // The same ID in another place is another engine.
    const override = { id: "browser", place: "server" } as const
    const choice = chooseEngine({ requirement: latex, slot, engines, override })
    expect(choice.problem).toBe("override-unavailable")
    expect(names(choice)).toEqual([null, "browser"])
  })

  test("an engine that misses something is not used, and says what", async () => {
    const missing = [{ kind: "toolchain" as const, name: "TeX Live" }]
    const engines = [
      await engine("browser", exact, { missing }),
      await engine("local", exact, { missing }),
      await engine("server", exact),
    ]
    const choice = chooseEngine({ requirement: latex, slot, engines })
    expect(names(choice)).toEqual(["server"])
    expect(choice.unavailable).toEqual([
      { id: "browser", place: "browser", reason: "missing", missing },
      { id: "local", place: "local", reason: "missing", missing },
    ])
  })
})

describe("exact or approximate", () => {
  const mismatch = async (
    requirement: Requirement,
    provides: ProvidedTarget[]
  ) => {
    const language = requirement.language
    const driver = createFakeDriver({ language, info: { provides } })
    const engines = [await probeEngine(driver, "browser")]
    return chooseEngine({ requirement, slot: "live", engines }).chosen!.mismatch
  }

  test("LaTeX", async () => {
    expect(await mismatch(latex, [xelatex, pdflatex("2026")])).toBeNull()
    expect(await mismatch(latex, [xelatex])).toBe("engine")
    expect(await mismatch(latex, [xelatex, pdflatex("2025")])).toBe("version")
    expect(await mismatch(latex, [])).toBe("unknown-version")
  })

  test("an unknown TeX Live release is never exact", async () => {
    expect(await mismatch(latex, [pdflatex(null)])).toBe("unknown-version")
    expect(await mismatch(latex, [pdflatex(null), pdflatex("2025")])).toBe(
      "version"
    )
  })

  test("Typst", async () => {
    const version = (version: string): ProvidedTarget[] => [
      { language: "typst", version },
    ]
    expect(await mismatch(typst, version("0.14.2"))).toBeNull()
    expect(await mismatch(typst, version("0.14.1"))).toBe("version")
    expect(await mismatch(typst, [])).toBe("unknown-version")
  })
})

describe("probeEngine", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const choose = (engines: Engine[]) =>
    chooseEngine({ requirement: latex, slot: "live", engines })

  test.each([
    ["rejects", async () => Promise.reject(new Error("no"))],
    [
      "throws",
      () => {
        throw new Error("no")
      },
    ],
  ])("a probe that %s makes the engine unavailable", async (_, probe) => {
    const driver = { ...createFakeDriver(), probe }
    const choice = choose([await probeEngine(driver, "browser")])
    expect(choice.problem).toBe("none")
    expect(choice.unavailable).toEqual([
      { id: "fake", place: "browser", reason: "failed", missing: [] },
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  test("a probe that never answers does not hold up the others", async () => {
    const silent = {
      ...createFakeDriver(),
      probe: () => new Promise<never>(() => {}),
    }
    const probes = Promise.all([
      probeEngine(silent, "browser", 3000),
      probeEngine(createFakeDriver({ id: "good" }), "local", 3000),
    ])
    await vi.advanceTimersByTimeAsync(3000)
    const choice = choose(await probes)
    expect(names(choice)).toEqual(["good"])
    expect(choice.unavailable).toMatchObject([{ reason: "no-answer" }])
  })
})
