import { monaco } from "./monaco.ts"
import type { CodeEditor } from "./types.ts"

const { GrowsOnlyWhenTypingBefore: before, GrowsOnlyWhenTypingAfter: after } =
  monaco.editor.TrackedRangeStickiness

/**
 * Remembers the carets, the scroll position and the folding of the file that
 * the editor shows. Call the result when it shows the file again.
 *
 * Others can edit the file in the meantime. Monaco would go back to the old
 * line numbers, and the user would then type in the wrong place.
 */
export function rememberPlaces(editor: CodeEditor): () => void {
  const model = editor.getModel()
  const state = editor.saveViewState()
  if (!model || !state) return () => {}

  /** What it returns reads the place where the text there has gone. */
  const follow = (place: monaco.IPosition, stickiness: number) => {
    const range = monaco.Range.fromPositions(place)
    const options = { description: "remembered-place", stickiness }
    const ids = model.deltaDecorations([], [{ range, options }])
    return () => {
      const now = model.getDecorationRange(ids[0]!)
      model.deltaDecorations(ids, [])
      return now?.getStartPosition() ?? place
    }
  }
  // As in the binding: a caret stays before new text, and a selection does not
  // grow at its start.
  const carets = state.cursorState.map(({ selectionStart, position }) => ({
    selectionStart: follow(
      selectionStart,
      monaco.Position.isBefore(selectionStart, position) ? after : before
    ),
    position: follow(
      position,
      monaco.Position.isBefore(position, selectionStart) ? after : before
    ),
  }))
  const top = follow(state.viewState.firstPosition, after)

  return () =>
    editor.restoreViewState({
      ...state,
      viewState: { ...state.viewState, firstPosition: top() },
      cursorState: carets.map(({ selectionStart, position }, i) => ({
        ...state.cursorState[i]!,
        selectionStart: selectionStart(),
        position: position(),
      })),
    })
}
