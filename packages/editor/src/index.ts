/**
 * The text editor: Monaco with Shiki's colours. Nothing of it loads before the
 * first call, so a page without an editor does not pay for it.
 */
import type {
  DiffOptions,
  DiffView,
  EditorOptions,
  ProjectEditor,
} from "./types.ts"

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

/** Beside Monaco, which is much larger, so it is there in time. */
const loadFont = () => import("./fonts.ts").then(({ fontReady }) => fontReady)
