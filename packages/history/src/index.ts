/**
 * The history of a project, without storage, network or screens.
 *
 * - `types.ts`: what the screens show and what they can ask for.
 * - `open.ts`: works it out from the parts that storage kept.
 *   - `past.ts`: every moment of the document, and who did what when.
 *   - `weave.ts`: all text that a file ever had, from which any two moments can
 *     be read.
 *   - `align.ts`, `rows.ts`, `changes.ts`, `diff.ts`: from two texts to words
 *     that differ, to lines, to changes, to files.
 *   - `places.ts`: headings, and which files a text asks for.
 *   - `undo.ts`: where a change is in today's text.
 *   - `wordings.ts`: one passage over time.
 */
export { openHistory } from "./open.ts"
export * from "./types.ts"
