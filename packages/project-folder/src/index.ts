/**
 * Writes a project into an ordinary folder, for compilers and other programs.
 * Only for Node.
 *
 * Names and contents come from collaborators, who can be hostile, and the
 * folder belongs to a person, who can change anything in it. So nothing is ever
 * written outside the folder, and nothing that someone changed is overwritten
 * or deleted without `settle`.
 */
export {
  forgetProjectFolder,
  forgetProjectFolders,
  openProjectFolder,
  setAsideRecords,
  type FolderProblem,
  type ForgetResult,
  type OpenOptions,
  type OpenResult,
} from "./open.ts"
export type { SkipReason } from "./names.ts"
export type { DiskProblem } from "./problems.ts"
export type {
  CheckResult,
  Conflict,
  OutsideVersion,
  ProjectFolder,
  ReadResult,
  SettleResult,
  WriteReport,
  WriteResult,
} from "./project-folder.ts"
