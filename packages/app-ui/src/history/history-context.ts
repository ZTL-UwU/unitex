import type { KnownFile } from "@unitex/history"
import type { FileId } from "@unitex/project-model"
import { createContext, useContext } from "react"

import type { Names, Timeline } from "./moments.ts"
import type { HistoryText } from "./text.ts"
import type { HistoryData, HistoryScreenProps } from "./types.ts"

/** What all parts of the screen need, so that it is not passed down. */
export interface HistoryContextValue {
  text: HistoryText
  now: Date
  history: HistoryData
  timeline: Timeline
  names: Names
  /** Whoever may not change the project sees neither who nor when. */
  canEdit: boolean
  /** Nothing can be changed now. Comparing still works. */
  offline: boolean
  me: string | null
  files: ReadonlyMap<FileId, KnownFile>
  colourLines: HistoryScreenProps["colourLines"]
  renderPicture: HistoryScreenProps["renderPicture"]
}

const HistoryContext = createContext<HistoryContextValue | null>(null)
export const HistoryProvider = HistoryContext.Provider

export function useHistory(): HistoryContextValue {
  const value = useContext(HistoryContext)
  if (!value) throw new Error("This is only for the history screen")
  return value
}
