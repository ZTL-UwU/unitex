/**
 * Completes, explains and formats Typst with Tinymist, which runs in a worker. Nothing
 * of it loads before `start`.
 *
 * - `typst-language.ts`: when it runs, and what it is asked.
 * - `project-files.ts`: keeps its files the same as the project's.
 * - `translate.ts`: from the Language Server Protocol to the editor.
 * - `worker-client.ts`, `tinymist-worker.ts`, `engine.ts`: how it runs in a
 *   browser. The desktop app can run it as a process and share the rest.
 */
export {
  createTypstLanguage,
  type TypstLanguage,
  type TypstLanguageOptions,
} from "./typst-language.ts"
