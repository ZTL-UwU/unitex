import type { PackageState } from "./engine.ts"

/** What users read that no part of TeX says. */

const elsewhere = "Build on this computer or on a server instead."

export const needsBiber = `The bibliography needs Biber, which does not run in the browser. ${elsewhere}`
export const needsMakeindex = `The index needs MakeIndex, which does not run in the browser. ${elsewhere}`
export const noMainFile = (path: string) => `The main file ${path} is missing.`
export const stopped = "TeX stopped before the end of the document."
export const noPdf = "The PDF could not be written."
export const bibtexStopped = "BibTeX stopped before it was done."
export const styleUnreachable = (style: string) =>
  `The bibliography style ${style}.bst could not be loaded. Check your connection.`

/** Why a package is missing, if it can be the browser's fault. */
export const missingPackageHint: Record<PackageState["index"], string | null> =
  {
    none: `The browser has only the most common packages. ${elsewhere}`,
    unreachable:
      "LaTeX packages could not be loaded. Check your connection and edit the document to try again.",
    loading: null,
    ready: null,
  }
export const missingFontHint =
  "Fonts of your computer cannot be used in the browser. Add the font file to the project, or build on this computer."
