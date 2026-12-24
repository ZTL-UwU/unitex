import { blend, formatHex, parse, wcagContrast } from "culori"
import { describe, expect, test } from "vitest"

import css from "@unitex/ui/globals.css?raw"
import { dark, light, themes } from "./themes.ts"

/** The app's own colours, as `--name`, from the real stylesheet. */
function app(selector: string) {
  const block = css.split(`\n${selector} {\n`)[1]!.split("\n}")[0]!
  return (name: string) => {
    const value = new RegExp(`^ {2}--${name}: (.+);$`, "m").exec(block)?.[1]
    return formatHex(parse(value ?? ""))
  }
}

describe.each([
  { type: "light" as const, palette: light, variable: app(":root") },
  { type: "dark" as const, palette: dark, variable: app(".dark") },
])("$type", ({ type, palette, variable }) => {
  const theme = themes[type]
  const color = (name: string) => theme.colors[name]!
  const tokens = [
    ...new Set(theme.settings.map(({ settings }) => settings.foreground!)),
  ]
  /** A colour with alpha as it looks on the page. */
  const onPage = (name: string) =>
    formatHex(blend([color("editor.background"), color(name)]))

  test("has the greys of the app", () => {
    expect(palette).toMatchObject({
      background: variable("background"),
      widget: variable("popover"),
      widgetHover: variable("accent"),
      ring: variable("ring"),
      muted: variable("muted-foreground"),
      error: variable("destructive"),
      warning: variable("warning"),
    })
  })

  test.each([
    "editor.background",
    "editor.lineHighlightBackground",
    "diffEditor.insertedLineBackground",
    "diffEditor.removedLineBackground",
  ])("all text is readable on %s", (back) => {
    expect(tokens.length).toBeGreaterThan(8)
    for (const token of tokens) {
      expect(wcagContrast(token, onPage(back)), token).toBeGreaterThanOrEqual(
        4.5
      )
    }
  })

  // As for the selections of collaborators in packages/ui.
  test.each([
    "editor.selectionBackground",
    "editor.inactiveSelectionBackground",
    "editor.wordHighlightBackground",
    "editor.findMatchBackground",
    "editor.findMatchHighlightBackground",
  ])("text stays readable on %s", (back) => {
    const text = color("editor.foreground")
    expect(wcagContrast(text, onPage(back))).toBeGreaterThanOrEqual(4.5)
    for (const token of tokens) {
      expect(wcagContrast(token, onPage(back)), token).toBeGreaterThanOrEqual(3)
    }
  })

  test.each([
    ["editorLineNumber.foreground", "editor.background"],
    ["editorLineNumber.foreground", "editor.lineHighlightBackground"],
    ["editor.placeholder.foreground", "editor.background"],
    ["editorWidget.foreground", "editorWidget.background"],
    ["editorHoverWidget.foreground", "editorHoverWidget.background"],
    ["textLink.foreground", "editorHoverWidget.background"],
    ["input.placeholderForeground", "input.background"],
    ["inputOption.activeForeground", "inputOption.activeBackground"],
    ["menu.foreground", "menu.background"],
    ["menu.selectionForeground", "menu.selectionBackground"],
    ["quickInputList.focusForeground", "quickInputList.focusBackground"],
    ["list.focusHighlightForeground", "list.focusBackground"],
    ["list.activeSelectionForeground", "list.activeSelectionBackground"],
    ["editorSuggestWidget.foreground", "editorSuggestWidget.background"],
    [
      "editorSuggestWidget.highlightForeground",
      "editorSuggestWidget.background",
    ],
    [
      "editorSuggestWidget.selectedForeground",
      "editorSuggestWidget.selectedBackground",
    ],
    [
      "editorSuggestWidget.focusHighlightForeground",
      "editorSuggestWidget.selectedBackground",
    ],
    ["editorSuggestWidgetStatus.foreground", "editorSuggestWidget.background"],
    ["keybindingLabel.foreground", "keybindingLabel.background"],
    ["pickerGroup.foreground", "quickInput.background"],
  ])("%s is readable on %s", (front, back) => {
    expect(wcagContrast(color(front), color(back))).toBeGreaterThanOrEqual(4.5)
  })

  test.each([
    "editorCursor.foreground",
    "editorError.foreground",
    "editorWarning.foreground",
    "editorInfo.foreground",
    "focusBorder",
  ])("%s is visible", (mark) => {
    expect(
      wcagContrast(color(mark), color("editor.background"))
    ).toBeGreaterThanOrEqual(3)
  })

  // `@shikijs/monaco` finds the kind of a token by its colour. See themes.ts.
  test("only comments and strings have their colours", () => {
    for (const { scope, settings } of theme.settings.slice(1)) {
      if (scope?.[0] === "comment" || scope?.[0] === "string") continue
      expect(scope?.[0]).not.toMatch(/comment|string|regex/)
      expect([palette.muted, palette.string]).not.toContain(settings.foreground)
    }
  })
})
