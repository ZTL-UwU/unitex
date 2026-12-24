import { createContext, useContext } from "react"

/**
 * All text of the viewer, in one object, as in `packages/app-ui/src/text.ts`.
 * To translate it, pass another one to `createPreview` and to
 * `PreviewTextProvider`.
 */
export const english = {
  // Pages
  pages: "Pages",
  page: (number: number) => `Page ${number}`,
  link: "Link to another place in this document",
  noPages: "This document has no pages",
  pageFailed: "This page could not be drawn. The PDF may still show it.",

  // Controls
  controls: "Page and zoom",
  pageNumber: "Page number",
  ofPages: (count: number) => `of ${count}`,
  zoom: "Zoom",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fitWidth: "Fit width",
  fitPage: "Fit page",
  downloadPdf: "Download PDF",
  makingPdf: "Preparing the PDF",

  // Notices
  incomplete: "Some text may be missing here",
  incompleteDetail:
    "This engine cannot draw every font. The PDF can still have all the text.",
  failed: "The preview stopped working",
  failedDetail: "Your text is safe. Try again, or download the PDF.",
  tryAgain: "Try again",
}
export type PreviewText = typeof english

const TextContext = createContext<PreviewText>(english)
export const PreviewTextProvider = TextContext.Provider
export function usePreviewText(): PreviewText {
  return useContext(TextContext)
}
