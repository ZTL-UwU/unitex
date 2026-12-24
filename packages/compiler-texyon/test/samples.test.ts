import { afterEach, describe, expect, test } from "vitest"

import { packages } from "./node-engine.ts"
import { sampleFiles, samples } from "./samples.ts"
import { countLeaks, open } from "./setup.ts"

/**
 * What the browser engine does differently from the manifest, which describes
 * the project's own engine. Everything else must be as the manifest says.
 */
const differences: Record<
  string,
  { expect?: "error"; pages?: number; diagnostics: [string, number, string][] }
> = {
  // Biber and MakeIndex do not run in the browser.
  "latex-bibliography-biber": {
    diagnostics: [
      ["main.tex", 12, "Citation 'alpha2024' on page 1 undefined"],
      ["main.tex", 13, "Citation 'beta2025' on page 1 undefined"],
      ["main.tex", 16, "Empty bibliography"],
      ["main.tex", 17, "There were undefined references"],
      ["main.tex", 17, "The bibliography needs Biber"],
    ],
  },
  "latex-index": {
    pages: 1,
    diagnostics: [["main.tex", 16, "The index needs MakeIndex"]],
  },
  // Fonts of the computer cannot be used. This one is not in TeX Live either.
  "latex-cjk": {
    expect: "error",
    diagnostics: [
      ["main.tex", 6, 'The font "Noto Sans CJK SC" cannot be found'],
      ["main.tex", 16, "not loadable"],
      ["main.tex", 19, 'The font "Noto Sans CJK JP" cannot be found'],
      ["main.tex", 19, "not loadable"],
      ["main.tex", 16, "Missing in font lmroman10-regular: 这 是"],
      ["main.tex", 19, "Missing in font lmroman10-regular: こ れ"],
    ],
  },
  // It prints the version of LuaTeX, with a command that only LuaTeX has.
  "latex-engine-lualatex": {
    expect: "error",
    diagnostics: [
      ["main.tex", 4, "Undefined control sequence"],
      ["main.tex", 4, "Missing $ inserted"],
      ["main.tex", 4, "Extra }, or forgotten $"],
      ["main.tex", 5, "Missing $ inserted"],
    ],
  },
}

/** Diagnostics that come on top of those in the manifest. */
const additions: Record<string, [string, number, string][]> = {
  "latex-error-missing-dollar": [["main.tex", 4, "Missing $ inserted"]],
  "latex-warning-undefined-reference": [
    ["main.tex", 4, "There were undefined references"],
  ],
}

afterEach(() => expect(countLeaks()).toBe(0))

describe("LaTeX samples", () => {
  test("there are some", () => expect(samples.length).toBeGreaterThan(17))

  test.each(samples)("$id", async (sample) => {
    const session = await open(sampleFiles(sample.folder), {
      main: sample.requirement.main,
      bundle: packages,
    })
    const build = await session.compile()
    const different = differences[sample.id]
    const ok = (different?.expect ?? sample.expect) === "ok"
    expect(build.last).toEqual({ type: "done", revision: 0, ok })
    // Nothing can be shown before an \input that does not exist.
    const pages =
      sample.id === "latex-error-missing-input"
        ? 0
        : (different?.pages ?? sample.pages ?? 1)
    expect(session.pages).toHaveLength(pages)
    for (const { ink, isShown } of await session.draw()) {
      if (sample.id !== "latex-error-missing-image") {
        expect(ink).toBeGreaterThan(20)
      }
      expect(isShown).toBe(true)
    }
    expect(session.incomplete).toBe(sample.id === "latex-error-missing-image")

    const expected = different
      ? different.diagnostics
      : [
          ...sample.diagnostics.map(
            ({ path, line, message }) => [path, line, message] as const
          ),
          ...(additions[sample.id] ?? []),
        ]
    const items = build.items.filter(({ severity }) => severity !== "info")
    expect(items.map(({ message }) => message)).toEqual(
      expected.map(([, , message]) => expect.stringContaining(message))
    )
    for (const [i, [path, line, message]] of expected.entries()) {
      expect(items[i]).toMatchObject({
        ...(!different && i < sample.diagnostics.length
          ? { severity: sample.diagnostics[i]!.severity }
          : {}),
        message: expect.stringContaining(message),
        file: { in: "project", path },
        range: { line },
      })
    }
  })
})
