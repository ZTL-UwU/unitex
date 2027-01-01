/**
 * The text editor: Monaco with Shiki's colours. Nothing of it loads before the
 * first call, so a page without an editor does not pay for it.
 */
import type { ProjectPath } from "@unitex/project-model"

import { languageOf } from "./languages.ts"
import type {
  ColouredText,
  DiffOptions,
  DiffView,
  EditorOptions,
  ProjectEditor,
} from "./types.ts"

export { canFormat } from "./languages.ts"
export type * from "./services.ts"
export { english, type EditorText } from "./text.ts"
export type * from "./types.ts"

/** Rejects if the editor cannot be loaded. Calling it again tries again. */
export async function createEditor(
  options: EditorOptions = {}
): Promise<ProjectEditor> {
  const [{ createEditor }, services] = await Promise.all([
    import("./editor.ts"),
    options.services,
    loadFont(),
  ])
  return createEditor({ ...options, services })
}

export async function createDiffView(options: DiffOptions): Promise<DiffView> {
  const [{ createDiffView }] = await Promise.all([
    import("./diff.ts"),
    loadFont(),
  ])
  return createDiffView(options)
}

/**
 * The colours of the editor for text outside of it, without loading Monaco. The
 * lines are those of one file, from its beginning. Null if it has no colours.
 */
export async function colourLines(
  path: ProjectPath,
  lines: readonly string[]
): Promise<ColouredText[][] | null> {
  const language = languageOf(path)
  if (language === "plaintext") return null
  const { colourLines } = await import("./colour-lines.ts")
  return colourLines(language, lines)
}

/** Beside Monaco, which is much larger, so it is there in time. */
const loadFont = () => import("./fonts.ts").then(({ fontReady }) => fontReady)
