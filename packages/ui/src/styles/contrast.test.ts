import {
  blend,
  type Color,
  differenceCiede2000,
  displayable,
  filterDeficiencyDeuter,
  filterDeficiencyProt,
  filterDeficiencyTrit,
  parse,
  wcagContrast,
} from "culori"
import { describe, expect, test } from "vitest"

import { cursorColors } from "../lib/cursor-colors.ts"
// The real stylesheet, so that no value is listed twice.
import css from "./globals.css?raw"

function readTheme(selector: string): Map<string, string> {
  const block = css.split(`\n${selector} {\n`)[1]?.split("\n}")[0]
  if (!block) throw new Error(`globals.css has no ${selector}`)
  return new Map(
    [...block.matchAll(/^ {2}--([\w-]+): (.+);$/gm)].map((m) => [m[1]!, m[2]!])
  )
}

const light = readTheme(":root")
const themes = {
  light,
  dark: new Map([...light, ...readTheme(".dark")]),
}

/** Everything that text and icons are placed on. */
const surfaces = [
  "background",
  "sidebar",
  "card",
  "popover",
  "muted",
  "accent",
  "sidebar-accent",
]
const cursors = cursorColors.map((n) => `cursor-${n}`)

describe.each(Object.entries(themes))("%s", (type, theme) => {
  const isDark = type === "dark"
  const value = (name: string) => {
    const text = theme.get(name)
    if (!text) throw new Error(`globals.css has no --${name}`)
    return text
  }
  const color = (name: string): Color => {
    const parsed = parse(value(name))
    if (!parsed) throw new Error(`--${name} is not a colour`)
    return parsed
  }
  const contrast = (front: string, back: string) =>
    wcagContrast(color(front), color(back))

  test.each(
    [
      "foreground",
      "muted-foreground",
      "destructive",
      "warning",
      "exact",
      "approximate",
    ].flatMap((text) => surfaces.map((surface) => [text, surface] as const))
  )("%s is readable text on %s", (text, surface) => {
    expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5)
  })

  // The tint of a badge, as in MatchLabel.
  test.each(["exact", "approximate"])("%s is readable on its tint", (name) => {
    const tint = { ...color(name), alpha: isDark ? 0.2 : 0.1 }
    for (const surface of ["popover", "sidebar", "accent", "sidebar-accent"]) {
      const back = blend([color(surface), tint])
      expect(wcagContrast(color(name), back), surface).toBeGreaterThanOrEqual(
        4.5
      )
    }
  })

  test.each(["inserted", "removed"])("text is readable where %s", (name) => {
    const line = blend([color("background"), color(`${name}-line`)])
    const word = blend([
      color("background"),
      color(`${name}-line`),
      color(`${name}-word`),
    ])
    // The chosen change is a little darker.
    const chosen = { ...color("foreground"), alpha: 0.04 }
    for (const back of [
      line,
      word,
      blend([line, chosen]),
      blend([word, chosen]),
    ])
      expect(wcagContrast(color("foreground"), back)).toBeGreaterThanOrEqual(7)
    expect(
      wcagContrast(color("muted-foreground"), blend([line, chosen]))
    ).toBeGreaterThanOrEqual(4.5)
    // The line below or through the words.
    expect(wcagContrast(color(name), word)).toBeGreaterThanOrEqual(3)
  })
  test("text is readable where something was found", () => {
    expect(contrast("foreground", "found")).toBeGreaterThanOrEqual(4.5)
    expect(contrast("muted-foreground", "found")).toBeGreaterThanOrEqual(3)
  })

  // Also on a tile in its own colour.
  test.each(["kind-document", "kind-image", "kind-data"])(
    "the icon in %s is visible",
    (name) => {
      const tint = { ...color(name), alpha: 0.15 }
      for (const surface of surfaces) {
        const back = blend([color(surface), tint])
        expect(wcagContrast(color(name), back), surface).toBeGreaterThanOrEqual(
          3
        )
      }
    }
  )

  test.each([
    ["primary-foreground", "primary"],
    ["secondary-foreground", "secondary"],
    ["accent-foreground", "accent"],
    ["popover-foreground", "popover"],
    ["card-foreground", "card"],
    ["background", "foreground"], // tooltips
    ...cursors.map((cursor) => ["cursor-foreground", cursor]),
  ] as [string, string][])("%s is readable text on %s", (text, surface) => {
    expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5)
  })

  // The mark of the focused element, and cursors in the text.
  test.each(
    ["ring", "sidebar-ring", ...cursors].flatMap((mark) =>
      surfaces.map((surface) => [mark, surface] as const)
    )
  )("%s is visible on %s", (mark, surface) => {
    expect(contrast(mark, surface)).toBeGreaterThanOrEqual(3)
  })

  test.each(cursors)("text is readable in the selection of %s", (cursor) => {
    const alpha = parseFloat(value("cursor-selection-opacity")) / 100
    const selection = { ...color(cursor), alpha }
    const back = blend([color("background"), selection])
    // Selections of two people can overlap.
    const twice = blend([color("background"), selection, selection])
    expect(wcagContrast(color("foreground"), twice)).toBeGreaterThanOrEqual(4.5)
    expect(
      wcagContrast(color("muted-foreground"), back)
    ).toBeGreaterThanOrEqual(3)
  })

  test.each([
    ["full colour vision", (c: Color) => c],
    ["deuteranopia", filterDeficiencyDeuter(1)],
    ["protanopia", filterDeficiencyProt(1)],
    ["tritanopia", filterDeficiencyTrit(1)],
  ] as [string, (color: Color) => Color][])(
    "cursors differ with %s",
    (_, see) => {
      const distance = differenceCiede2000()
      for (const [i, a] of cursors.entries()) {
        for (const b of cursors.slice(i + 1)) {
          expect(
            distance(see(color(a)), see(color(b))),
            `${a} and ${b}`
          ).toBeGreaterThanOrEqual(10)
        }
      }
    }
  )

  test("our colours exist in sRGB, so every screen shows them alike", () => {
    const ours = ["warning", "exact", "approximate"]
    const kinds = ["kind-document", "kind-image", "kind-data"]
    for (const name of [...ours, ...kinds, ...cursors]) {
      expect(displayable(color(name)), name).toBe(true)
    }
  })
})
