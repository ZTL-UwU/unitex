/** What users read that no part of TeX says. */

const elsewhere = "Choose another engine for this project."

export const needsBibliography = (program: string) =>
  `The bibliography needs ${program}, which this engine cannot run yet. ${elsewhere}`
export const needsMakeindex = `The index needs MakeIndex, which this engine cannot run yet. ${elsewhere}`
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
