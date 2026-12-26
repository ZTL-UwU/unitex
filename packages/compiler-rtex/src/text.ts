/** What users read that no part of TeX says. */

const elsewhere = "Choose another engine for this project."

export const needsBibliography = (program: string) =>
  `The bibliography needs ${program}, which this engine cannot run yet. ${elsewhere}`
export const noMainFile = (path: string) => `The main file ${path} is missing.`
export const outOfTime = (seconds: number) =>
  `LaTeX was stopped after ${seconds} seconds. Something in the document may never end.`
export const outOfMemory =
  "LaTeX was stopped because the document needs too much memory."
export const outOfStorage =
  "LaTeX was stopped because the document writes too much."
export const stopped = "LaTeX stopped before the end of the document."
export const noPdf = "The PDF could not be written."
export const unreachable =
  "LaTeX files could not be loaded. Check your connection and build again."
export const needsProgram = (what: "glossary" | "nomenclature" | "index") =>
  `The ${what} needs a program that this engine cannot run yet. ${elsewhere}`
export const programStopped = (program: string) =>
  `${program} stopped before it was done.`
export const programTimeout = (program: string, seconds: number) =>
  `${program} was stopped after ${seconds} seconds.`
export const programMemory = (program: string) =>
  `${program} was stopped because it needs too much memory.`
export const programOutput = (program: string) =>
  `${program} was stopped because it writes too much.`
export const tooManyFiles = (program: string) =>
  `The document has more parts than ${program} can handle here. Some may be missing.`
export const indexTag = (tag: string) =>
  `The index ${tag} was left out. Use only letters, digits, hyphens and underscores in its name.`
export const missingIndexStyle = (name: string) =>
  `The index style ${name}.ist was not found.`
export const missingBibStyle = (name: string) =>
  `The bibliography style ${name}.bst was not found.`
export const unsettled =
  "References still changed after the last run, so some may be wrong."
