import {
  decodeMessage,
  type DrawnFont,
  type SourceLocation,
  type WirePreview,
} from "@unitex/compiler-api"

type ProjectPath = SourceLocation["path"]

/** What record.ts writes for a document. */
export interface Recording {
  /** The whole document, without its fonts. They have their own file. */
  start: WirePreview
  /** What an edit of one paragraph changes, and the paragraph's unit. */
  edit?: WirePreview
  edited?: number
  /** What TeX makes of the whole document after the edit. */
  editedPdf?: Uint8Array<ArrayBuffer>
  units: { id: number; path: ProjectPath; first: number; last: number }[]
  /** The source, after the edit. */
  files: Record<ProjectPath, string>
}
type DrawnPages = Extract<WirePreview, { kind: "drawn-pages" }>

export interface Sample extends Omit<Recording, "start" | "edit"> {
  start: DrawnPages
  edit?: DrawnPages
  /** The PDF of the same run. */
  pdf: Uint8Array<ArrayBuffer>
}

/** Puts the files of a recording together. `read` gets one by its ending. */
export async function loadSample(
  read: (ending: "bin" | "fonts" | "pdf") => Promise<Uint8Array<ArrayBuffer>>
): Promise<Sample> {
  const [bin, fonts, pdf] = await Promise.all([
    read("bin"),
    read("fonts"),
    read("pdf"),
  ])
  const recording = decodeMessage(bin) as Recording
  const start = recording.start as DrawnPages
  const needsPdf = start.pages.some(({ pdf }) => pdf !== null)
  return {
    ...recording,
    edit: recording.edit as DrawnPages | undefined,
    pdf,
    start: {
      ...start,
      fonts: decodeMessage(fonts) as DrawnFont[],
      ...(needsPdf && { pdf: pdf.slice() }),
    },
  }
}
