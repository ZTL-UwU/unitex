import type { editor } from "monaco-editor/editor"

import { fontFamily } from "./fonts.ts"
import type { EditorSettings } from "./types.ts"

/** What the editor and the diff view have in common. */
export function baseOptions({
  fontSize = 13,
  wrap = true,
}: Pick<EditorSettings, "fontSize" | "wrap">): editor.IEditorOptions &
  editor.IGlobalEditorOptions & { "bracketPairColorization.enabled": boolean } {
  return {
    automaticLayout: true,
    fontFamily,
    fontSize,
    lineHeight: 1.65,
    wordWrap: wrap ? "on" : "off",
    padding: { top: 8, bottom: 8 },
    minimap: { enabled: false },
    // The box around the editor hides what sticks out, such as messages.
    fixedOverflowWidgets: true,
    scrollBeyondLastLine: false,
    // If someone else edits the text above during the drag, Monaco moves other
    // characters than the user chose.
    dragAndDrop: false,
    guides: { indentation: false },
    // Prose has brackets without a partner, as in "1)" and "[0, 1)", and Monaco
    // would paint those red. It reads only this spelling.
    "bracketPairColorization.enabled": false,
    // For new files. In others, Monaco finds out what they use.
    tabSize: 2,
    // The services in `EditorOptions` decide where there is something to offer.
    // Monaco's own guess is every word of the file, which is noise in prose.
    quickSuggestions: { other: true, comments: true, strings: true },
    wordBasedSuggestions: "off",
    // Brackets and full stops are text here, and must not choose anything.
    acceptSuggestionOnCommitCharacter: false,
    // Behind `\centering`, Enter is a new line, even if the list is still open.
    acceptSuggestionOnEnter: "smart",
    suggest: { showWords: false, snippetsPreventQuickSuggestions: false },
    overviewRulerBorder: false,
    scrollbar: {
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10,
      verticalSliderSize: 6,
      horizontalSliderSize: 6,
    },
    // As high as the rows of the app's menus.
    suggestLineHeight: 28,
  }
}

/**
 * The element that the caller puts on the page. Monaco adds its menus to it, and
 * they find the theme's colours only below a `monaco-component`.
 */
export function createElement() {
  const element = document.createElement("div")
  element.className = "unitex-editor monaco-component"
  return element
}
