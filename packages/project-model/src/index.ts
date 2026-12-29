/**
 * Project format, open projects and storage interfaces.
 *
 * - `project.ts`: open or create a project, read and change it.
 * - `take-snapshot.ts`: what compilers get.
 * - `import-export.ts`, `zip.ts`: folders and archives.
 * - `history.ts`: who changed what and when.
 * - `local-history.ts`: how the storage of this computer records that.
 * - `@unitex/project-model/memory`: storage that forgets, for tests.
 * - `@unitex/project-model/contract`: tests that every storage adapter runs.
 */
export * from "./api-version.ts"
export * from "./bytes.ts"
export * from "./document.ts"
export * from "./history.ts"
export * from "./ids.ts"
export * from "./local-history.ts"
export {
  exportFiles,
  importFiles,
  IMPORT_LIMITS,
  storeImported,
  type ExportedFile,
  type ImportedFile,
  type ImportLimits,
  type ImportResult,
  type KeptAsBinary,
  type RawFile,
  type SkippedFile,
} from "./import-export.ts"
export * from "./path.ts"
export * from "./project.ts"
export * from "./requirement.ts"
export * from "./snapshot.ts"
export * from "./storage.ts"
export {
  diffSnapshots,
  sameRequirement,
  takeSnapshot,
  type BlobProblem,
  type SnapshotResult,
} from "./take-snapshot.ts"
export { toLineFeeds } from "./text.ts"
export { exportZip, importZip } from "./zip.ts"
