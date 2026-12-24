import type { ThemeRegistration } from "shiki/core"

/**
 * The light and the dark theme, in the greys of the app. Monaco reads no CSS
 * variables, so the greys are copied from `globals.css`. A test compares them
 * and checks that every colour is readable.
 */
interface Palette {
  background: string
  /** The app's --popover, for boxes over the text. */
  widget: string
  widgetHover: string
  border: string
  ring: string
  text: string
  /** Line numbers, hints and comments. */
  muted: string
  /** Brackets and separators. Must differ from `muted`, see `colours`. */
  punctuation: string
  line: string
  selection: string
  inactiveSelection: string
  match: string
  otherMatches: string
  occurrence: string
  /** Seen through in the diff view, so that all text on them is readable. */
  inserted: string
  removed: string
  error: string
  warning: string
  info: string
  /** `\section`, `\frac`, and functions. */
  command: string
  /** `\begin`, `\usepackage`, `#set`, `if`. */
  keyword: string
  string: string
  number: string
  /** What someone gave a name: labels, citations, environments, keys. */
  name: string
}

export const light: Palette = {
  background: "#ffffff",
  widget: "#ffffff",
  widgetHover: "#f5f5f5",
  border: "#e5e5e5",
  ring: "#868686",
  text: "#0a0a0a",
  muted: "#6d6d6d",
  punctuation: "#5e5e5e",
  line: "#f9f9f9",
  selection: "#dcdcdc",
  inactiveSelection: "#ebebeb",
  match: "#ffd978",
  otherMatches: "#fff0c8",
  occurrence: "#ebebeb",
  inserted: "#00b04a0d",
  removed: "#ff64670d",
  error: "#dd000e",
  warning: "#8c5f0e",
  info: "#6d6d6d",
  command: "#1a56b0",
  keyword: "#7c3aa8",
  string: "#1f6b3a",
  number: "#994607",
  name: "#0b6470",
}

export const dark: Palette = {
  background: "#0a0a0a",
  widget: "#171717",
  widgetHover: "#262626",
  border: "#2e2e2e",
  ring: "#737373",
  text: "#e5e5e5",
  muted: "#a1a1a1",
  punctuation: "#b0b0b0",
  line: "#141414",
  selection: "#3a3a3a",
  inactiveSelection: "#262626",
  match: "#5f3f00",
  otherMatches: "#40300d",
  occurrence: "#2a2a2a",
  inserted: "#8fd0a020",
  removed: "#ff646728",
  error: "#ff6467",
  warning: "#edb345",
  info: "#a1a1a1",
  command: "#8fbdfa",
  keyword: "#cfa6f2",
  string: "#8fd0a0",
  number: "#eeb27c",
  name: "#7fcbd3",
}

/**
 * Colours of the text, by scope of the grammars.
 *
 * `@shikijs/monaco` turns colours back into scopes, and takes the first scope
 * here that has the colour. Monaco then looks for "comment" and "string" in it
 * and ignores brackets there. So these two come first in their group, and no
 * other group may use their colours.
 */
const colours = (p: Palette): NonNullable<ThemeRegistration["settings"]> => {
  const style = (scope: string[], foreground: string, fontStyle?: string) => ({
    scope,
    settings: { foreground, fontStyle },
  })
  return [
    { settings: { foreground: p.text, background: p.background } },
    style(["comment", "punctuation.definition.comment"], p.muted),
    style(
      [
        "string",
        "markup.raw",
        "punctuation.definition.string",
        "punctuation.definition.raw",
        "constant.character.escape",
      ],
      p.string
    ),
    style(
      [
        "punctuation",
        "meta.brace",
        "keyword.operator",
        "keyword.control.equation",
      ],
      p.punctuation
    ),
    style(
      ["constant.numeric", "constant.language", "keyword.other.unit"],
      p.number
    ),
    style(
      [
        "support.function",
        "entity.name.function",
        "constant.character.math",
        "constant.other.general.math",
        "constant.other.math",
        "keyword.other.item.latex",
        "punctuation.definition.list",
        "punctuation.definition.function",
        "punctuation.definition.constant",
        "punctuation.definition.string.begin.tex",
        "punctuation.definition.string.end.tex",
        "punctuation.definition.string.begin.latex",
        "punctuation.definition.string.end.latex",
        "punctuation.definition.string.begin.math",
        "punctuation.definition.string.end.math",
      ],
      p.command
    ),
    style(
      [
        "keyword",
        "storage",
        "support.function.be",
        "support.function.be punctuation.definition.function",
        "keyword punctuation.definition.function",
        "keyword punctuation.definition.keyword",
        "storage punctuation.definition.function",
        "entity.name.function.hash",
      ],
      p.keyword
    ),
    style(
      [
        "entity.name.type",
        "entity.name.tag",
        "entity.other.attribute-name",
        "constant.other.reference",
        "string.other.label",
        "string.other.reference",
        "string.other.reference punctuation",
        "variable.parameter.function.latex",
        "variable.parameter.definition.label",
        "variable.other.constant",
        "support.class.latex",
        "support.type",
        "support.variable",
        "markup.underline.link",
      ],
      p.name
    ),
    style(["support.function.key.bibtex"], p.command),
    style(["entity.name.section", "markup.heading"], p.text, "bold"),
    style(["markup.heading punctuation.definition.heading"], p.text, "bold"),
    style(["markup.bold"], p.text, "bold"),
    style(["markup.italic"], p.text, "italic"),
    style(["invalid"], p.error),
  ]
}

const surfaces = (p: Palette): Record<string, string> => ({
  foreground: p.text,
  focusBorder: p.ring,
  descriptionForeground: p.muted,
  "icon.foreground": p.text,
  "widget.border": p.border,
  // The shadows are in editor.css, as the app has them.
  "widget.shadow": "#00000000",
  "selection.background": p.selection,
  "textLink.foreground": p.command,
  "textLink.activeForeground": p.command,

  "editor.background": p.background,
  "editor.foreground": p.text,
  "editorCursor.foreground": p.text,
  "editorLineNumber.foreground": p.muted,
  "editorLineNumber.activeForeground": p.text,
  "editorGutter.foldingControlForeground": p.muted,
  "editor.foldPlaceholderForeground": p.muted,
  "editor.foldBackground": p.line,
  "editor.lineHighlightBackground": p.line,
  "editor.lineHighlightBorder": "#00000000",
  "editor.selectionBackground": p.selection,
  "editor.inactiveSelectionBackground": p.inactiveSelection,
  "editor.selectionHighlightBackground": p.occurrence,
  "editor.wordHighlightBackground": p.occurrence,
  "editor.wordHighlightStrongBackground": p.occurrence,
  "editor.wordHighlightTextBackground": p.occurrence,
  "editor.findMatchBackground": p.match,
  "editor.findMatchHighlightBackground": p.otherMatches,
  "editor.findRangeHighlightBackground": p.line,
  "editor.rangeHighlightBackground": p.line,
  "editorBracketMatch.background": p.inactiveSelection,
  "editorBracketMatch.border": p.ring,
  "editorWhitespace.foreground": p.ring,
  "editor.placeholder.foreground": p.muted,

  "editorError.foreground": p.error,
  "editorWarning.foreground": p.warning,
  "editorInfo.foreground": p.info,
  "editorMarkerNavigation.background": p.widget,
  "editorMarkerNavigationError.background": p.error,
  "editorMarkerNavigationWarning.background": p.warning,
  "editorMarkerNavigationInfo.background": p.info,

  "editorOverviewRuler.border": "#00000000",
  "editorOverviewRuler.errorForeground": p.error,
  "editorOverviewRuler.warningForeground": p.warning,
  "editorOverviewRuler.infoForeground": p.info,
  "editorOverviewRuler.findMatchForeground": p.match,
  "editorOverviewRuler.bracketMatchForeground": p.ring,
  "editorOverviewRuler.wordHighlightForeground": p.border,
  "editorOverviewRuler.wordHighlightStrongForeground": p.border,
  "editorOverviewRuler.selectionHighlightForeground": p.border,
  "scrollbar.shadow": "#00000000",
  "scrollbarSlider.background": `${p.ring}40`,
  "scrollbarSlider.hoverBackground": `${p.ring}70`,
  "scrollbarSlider.activeBackground": `${p.ring}90`,

  "editorWidget.background": p.widget,
  "editorWidget.foreground": p.text,
  "editorWidget.border": p.border,
  "editorWidget.resizeBorder": p.border,
  "editorHoverWidget.background": p.widget,
  "editorHoverWidget.foreground": p.text,
  "editorHoverWidget.border": p.border,
  "editorHoverWidget.statusBarBackground": p.widget,
  "editorSuggestWidget.background": p.widget,
  "editorSuggestWidget.foreground": p.text,
  "editorSuggestWidget.border": p.border,
  "editorSuggestWidget.selectedBackground": p.widgetHover,
  "editorSuggestWidget.selectedForeground": p.text,
  "editorSuggestWidget.selectedIconForeground": p.text,
  "editorSuggestWidget.highlightForeground": p.command,
  "editorSuggestWidget.focusHighlightForeground": p.command,
  "editorSuggestWidgetStatus.foreground": p.muted,
  "toolbar.hoverBackground": p.widgetHover,
  "input.background": p.background,
  "input.foreground": p.text,
  "input.border": p.border,
  "input.placeholderForeground": p.muted,
  "inputOption.activeBackground": p.selection,
  "inputOption.activeForeground": p.text,
  "inputOption.activeBorder": p.ring,
  "inputValidation.errorBackground": p.widget,
  "inputValidation.errorForeground": p.text,
  "inputValidation.errorBorder": p.error,
  errorForeground: p.error,

  "quickInput.background": p.widget,
  "quickInput.foreground": p.text,
  "quickInputTitle.background": p.widget,
  "quickInputList.focusBackground": p.widgetHover,
  "quickInputList.focusForeground": p.text,
  "pickerGroup.border": p.border,
  "pickerGroup.foreground": p.muted,
  "keybindingLabel.background": p.widgetHover,
  "keybindingLabel.foreground": p.text,
  "keybindingLabel.border": p.border,
  "keybindingLabel.bottomBorder": p.border,
  "list.hoverBackground": p.widgetHover,
  "list.focusBackground": p.widgetHover,
  "list.focusForeground": p.text,
  "list.activeSelectionBackground": p.widgetHover,
  "list.activeSelectionForeground": p.text,
  "list.inactiveSelectionBackground": p.widgetHover,
  "list.inactiveSelectionForeground": p.text,
  "list.highlightForeground": p.command,
  "list.focusHighlightForeground": p.command,
  "menu.background": p.widget,
  "menu.foreground": p.text,
  "menu.border": p.border,
  "menu.separatorBackground": p.border,
  "menu.selectionBackground": p.widgetHover,
  "menu.selectionForeground": p.text,
  "button.background": p.text,
  "button.foreground": p.background,

  // The words that changed are underlined instead, see editor.css.
  "diffEditor.insertedTextBackground": "#00000000",
  "diffEditor.removedTextBackground": "#00000000",
  "diffEditor.insertedLineBackground": p.inserted,
  "diffEditor.removedLineBackground": p.removed,
  "diffEditorOverview.insertedForeground": p.string,
  "diffEditorOverview.removedForeground": p.error,
  "diffEditor.diagonalFill": p.border,
  "diffEditor.border": p.border,
})

const theme = (type: "light" | "dark", palette: Palette) => ({
  name: `unitex-${type}`,
  type,
  fg: palette.text,
  bg: palette.background,
  colors: surfaces(palette),
  settings: colours(palette),
})

export const themes = {
  light: theme("light", light),
  dark: theme("dark", dark),
} satisfies Record<string, ThemeRegistration>
