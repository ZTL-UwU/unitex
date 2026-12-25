/**
 * What the shells share behind the screens. This part is for the list of
 * projects and stays small. `@unitex/workspace/window` is the window of an open
 * project, with the editor, the compilers and the preview.
 */
export { addFilesTo } from "./add-files.ts"
export type { AvailableEngine } from "./compile-session.ts"
export { fileNameOf, pickFiles, saveFile } from "./device-files.ts"
export { forgetProjectState } from "./device-state.ts"
export type { DocumentSession, SaveProblem } from "./document-session.ts"
export { lazyDriver } from "./lazy-driver.ts"
export * from "./projects.ts"
export { createStore, useStore, useStores, type Store } from "./store.ts"
export type { Language } from "./templates.ts"
