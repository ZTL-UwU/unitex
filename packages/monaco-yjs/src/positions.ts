import * as Y from "yjs"

import type { SelectionPosition } from "./awareness.ts"

/**
 * Whether a position that someone sent is in this text. Ask before Yjs sees it,
 * because Yjs would add a shared type to the document for any `tname` that it
 * is asked about.
 */
export function isInText(
  text: Y.Text,
  { type, tname }: SelectionPosition
): boolean {
  const self = Y.createRelativePositionFromTypeIndex(text, 0, -1)
  return (
    Y.compareIDs((type ?? null) as Y.ID | null, self.type) &&
    (tname ?? null) === self.tname
  )
}

/** Undefined if the text that the position refers to has not arrived yet. */
export function lookUp(
  text: Y.Text,
  position: Y.RelativePosition
): number | undefined {
  const found = Y.createAbsolutePositionFromRelativePosition(
    position,
    text.doc!,
    false
  )
  if (found?.type !== text) return undefined
  return Math.min(found.index, text.length)
}

/** Where someone's position is in this text, or undefined if it is not. */
export const offsetOf = (
  text: Y.Text,
  position: SelectionPosition
): number | undefined =>
  isInText(text, position)
    ? lookUp(text, Y.createRelativePositionFromJSON(position))
    : undefined
