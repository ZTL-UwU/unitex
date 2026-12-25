import { createContext, useContext } from "react"

export type FrameView = "editor" | "split" | "preview"

/**
 * - `wide`: files, editor and preview side by side.
 * - `medium`: editor and preview side by side, files slide in.
 * - `narrow`: editor or preview, files slide in.
 */
export type FrameSize = "wide" | "medium" | "narrow"

export interface Frame {
  size: FrameSize
  filesOpen: boolean
  toggleFiles: () => void
  showFiles: () => void
  /** Closes the files if they lie over the editor. */
  filePicked: () => void
  problemsOpen: boolean
  setProblemsOpen: (open: boolean) => void
  showProblems: () => void
  /** Never `split` in a narrow window. */
  view: FrameView
  setView: (view: FrameView) => void
  /** Makes room for the preview if there is none. */
  showPreview: () => void
  /** What last had the focus in the editor. */
  lastInEditor: () => HTMLElement | null
}

export const FrameContext = createContext<Frame | null>(null)

/** Null outside an `EditorFrame`. */
export function useFrame(): Frame | null {
  return useContext(FrameContext)
}
