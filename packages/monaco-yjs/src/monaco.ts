/**
 * The parts of Monaco that the binding uses, written out so that this package
 * does not depend on it. `test/binding.test.ts` checks them against the real
 * types. The numbers are Monaco's enums.
 */
export const LF = 1 // EndOfLinePreference.LF
export const LF_SEQUENCE = 0 // EndOfLineSequence.LF
export const NEVER_GROWS = 1 // TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
export const ABOVE = 1 // ContentWidgetPositionPreference.ABOVE
export const BELOW = 2 // ContentWidgetPositionPreference.BELOW

export interface Disposable {
  dispose(): void
}
type Event<T> = (listener: (event: T) => void) => Disposable

export interface Position {
  readonly lineNumber: number
  readonly column: number
}
export interface Range {
  readonly startLineNumber: number
  readonly startColumn: number
  readonly endLineNumber: number
  readonly endColumn: number
}
export interface Selection {
  readonly selectionStartLineNumber: number
  readonly selectionStartColumn: number
  readonly positionLineNumber: number
  readonly positionColumn: number
}

export interface ContentChange {
  readonly changes: readonly {
    readonly rangeOffset: number
    readonly rangeLength: number
    readonly text: string
  }[]
  readonly eol: string
  readonly versionId: number
  readonly isFlush: boolean
  readonly isEolChange: boolean
}

/** `monaco.editor.ITextModel` */
export interface Model {
  getValue(eol?: number): string
  setValue(value: string): void
  getValueLength(eol?: number): number
  getVersionId(): number
  getEOL(): string
  setEOL(eol: number): void
  getOffsetAt(position: Position): number
  getPositionAt(offset: number): Position
  getLineContent(lineNumber: number): string
  getLineMaxColumn(lineNumber: number): number
  applyEdits(edits: { range: Range; text: string }[]): void
  pushStackElement(): void
  popStackElement(): void
  undo(): void | Promise<void>
  redo(): void | Promise<void>
  canUndo(): boolean
  canRedo(): boolean
  readonly onDidChangeContent: Event<ContentChange>
  readonly onWillDispose: Event<void>
}

export interface Decoration {
  range: Range
  options: {
    stickiness: number
    className?: string
    beforeContentClassName?: string
    showIfCollapsed?: boolean
  }
}
export interface ContentWidget {
  getId(): string
  getDomNode(): HTMLElement
  getPosition(): { position: Position; preference: number[] } | null
}
export interface MouseEvent {
  readonly event: { readonly posx: number; readonly posy: number }
  readonly target: { readonly position: Position | null }
}

/** `monaco.editor.ICodeEditor` */
export interface Editor {
  getModel(): unknown
  getDomNode(): HTMLElement | null
  hasTextFocus(): boolean
  getSelections(): Selection[] | null
  setSelections(selections: readonly Selection[]): void
  revealPositionInCenterIfOutsideViewport(position: Position): void
  getScrolledVisiblePosition(
    position: Position
  ): { top: number; left: number; height: number } | null
  createDecorationsCollection(): {
    set(decorations: readonly Decoration[]): unknown
    clear(): void
  }
  addContentWidget(widget: ContentWidget): void
  layoutContentWidget(widget: ContentWidget): void
  removeContentWidget(widget: ContentWidget): void
  readonly onDidCompositionStart: Event<void>
  readonly onDidCompositionEnd: Event<void>
  readonly onDidFocusEditorText: Event<void>
  readonly onDidBlurEditorText: Event<void>
  readonly onDidChangeCursorSelection: Event<unknown>
  readonly onDidChangeModel: Event<unknown>
  readonly onDidDispose: Event<void>
  readonly onMouseMove: Event<MouseEvent>
  readonly onMouseLeave: Event<unknown>
}
