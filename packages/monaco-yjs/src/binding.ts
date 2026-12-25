import type { Awareness } from "y-protocols/awareness"
import * as Y from "yjs"

import type { AwarenessState } from "./awareness.ts"
import { RemoteCarets } from "./carets.ts"
import {
  apply,
  difference,
  fromDelta,
  hold,
  move,
  moveBack,
  rebase,
  release,
  replaceLoneHalves,
  takeBack,
  textLength,
  totalGrowth,
  type Edit,
  type Edits,
  type Side,
} from "./edits.ts"
import {
  LF,
  LF_SEQUENCE,
  type ContentChange,
  type Disposable,
  type Editor,
  type Model,
  type Range,
  type Selection,
} from "./monaco.ts"
import { readText, Repairs } from "./repair.ts"
import { keepStep, replaceUndo } from "./undo.ts"

/** How long an input method can keep edits on other lines waiting. */
const LONGEST_HOLD = 2000
/** From here on, Monaco joins the edits that it gets at once into one. */
const JOINED_EDITS = 1000
/** An edit that replaces this much can consist of many small ones. */
const LONG_EDIT = 500

export interface MonacoBindingOptions {
  /** Has to be in a document already. */
  text: Y.Text
  /** Its content is replaced by that of `text`. */
  model: Model
  /**
   * Shares the user's selection, and brings those of the others. The field
   * `user` is not set here, see `awarenessStateSchema`. Load `styles.css` as
   * well.
   */
  awareness?: Awareness
  /**
   * Pass one to keep the user's undo history longer than the binding. Give each
   * text its own. Several bindings of the same text can share it. While bound,
   * it records only changes made on this machine, and Monaco decides where a
   * step ends.
   */
  undoManager?: Y.UndoManager
  /**
   * The editor and the shared text had come apart, and the editor now shows the
   * shared text again. That is always a bug here, so please log it. The numbers
   * are the length that the shared text should have had, and what it had.
   */
  onMismatch?: (lengths: { expected: number; shared: number }) => void
  /**
   * Someone deleted `text` from its document. The model keeps its content, and
   * the user can go on typing, but nothing is shared any more. To add the text
   * again, dispose of this binding, put the model's value into a new `Y.Text`,
   * and bind that to the same model.
   */
  onTextDeleted?: () => void
}

/** Two bindings on one model would send every edit twice. */
const boundModels = new WeakSet<Model>()

/**
 * Keeps a Monaco model the same as a `Y.Text`.
 *
 * Remote edits go into the model at once, except while the user composes text
 * with an input method, such as one for Chinese. An edit from elsewhere would
 * then make the input method replace the wrong characters, for everyone. So the
 * binding holds such edits back, and at all times:
 *
 *     shared text = editor text + held edits
 *
 * `docs/spikes/S3-ime.md` has the reasons, and the rules by number.
 *
 * The app can edit either of the two at any time, with one exception. Do not
 * edit the model in a transaction that has already changed the text, or in an
 * observer of the text. The binding has not heard of that change yet, and could
 * put the edit in the wrong place.
 *
 * Undo in Monaco knows nothing of remote edits, so make the model read-only or
 * dispose of it if it outlives its binding.
 */
export class MonacoBinding {
  private readonly text: Y.Text
  private readonly model: Model
  private readonly awareness: Awareness | undefined
  private readonly undoManager: Y.UndoManager
  private readonly onMismatch: MonacoBindingOptions["onMismatch"]
  private readonly onTextDeleted: MonacoBindingOptions["onTextDeleted"]
  private readonly repairs: Repairs
  private readonly carets: RemoteCarets | undefined
  private readonly subscriptions: Disposable[]
  /** The editors attached, each with what detaches it. */
  private readonly editors = new Map<Editor, () => void>()

  /** Remote edits that the model does not have yet. */
  private held: Edits = []
  /** Editors in which an input method is composing text. */
  private readonly composing = new Set<Editor>()
  /** Puts held edits into the model soon. Until then they stay held. */
  private releaseTimer: ReturnType<typeof setTimeout> | undefined
  private longHoldTimer: ReturnType<typeof setTimeout> | undefined

  /** The last version of the model that we were told about. */
  private version: number
  /** How many changes at the end of Monaco's next event are our own. */
  private ownChanges = 0
  /** Monaco is telling us about an edit, and is not done with it. */
  private inEvent = false
  /** The offsets in Monaco's events are of no use. Compare the whole text. */
  private replaced = false
  /** `held` may lack something, for a reason that is no bug. Compare. */
  private unsure = true
  private textDeleted = false
  private disposed = false

  /** The editor whose selection the others see: the last one with the focus. */
  private active: Editor | undefined
  /** What we last put into the awareness. */
  private published: AwarenessState["selection"] | undefined
  /** What we published may be out of date, without a move of the caret. */
  private unpublished = false
  /** Where carets go when the held edits go in. */
  private side: Side = "before"

  constructor(options: MonacoBindingOptions) {
    const { text, model, awareness } = options
    const { doc } = text
    if (!doc) throw new Error("The text is not in a document yet")
    if (boundModels.has(model)) throw new Error("The model is already bound")
    boundModels.add(model)

    this.text = text
    this.model = model
    this.awareness = awareness
    this.onMismatch = options.onMismatch
    this.onTextDeleted = options.onTextDeleted
    this.undoManager = options.undoManager ?? new Y.UndoManager(text)
    this.repairs = new Repairs(text)
    this.carets =
      awareness &&
      new RemoteCarets(text, model, awareness, (offset) =>
        moveBack(this.held, offset)
      )

    this.repairs.run()
    // Not as an edit. That would push the caret to the end of the file, in an
    // editor that shows the model already.
    if (model.getValueLength() === 0) model.setValue(readText(text))
    model.setEOL(LF_SEQUENCE)
    this.version = model.getVersionId()
    text.observe(this.onShared)
    // Not in `onShared`: a change to the model or the text from inside an
    // observer would confuse the other observers of the same transaction.
    doc.on("afterAllTransactions", this.settle)
    doc.on("destroy", this.disposeBound)
    this.subscriptions = [
      model.onDidChangeContent(this.onModel),
      model.onWillDispose(() => {
        // Nobody will see them, and the shared text has them.
        this.held = []
        this.dispose()
      }),
      replaceUndo({
        model,
        undoManager: this.undoManager,
        origin: this,
        isOn: () => !this.textDeleted,
        isComposing: () => this.composing.size > 0,
        replay: this.replay,
      }),
    ]
    if (!options.undoManager) {
      this.subscriptions.push({ dispose: () => this.undoManager.destroy() })
    }
    this.settle()
  }

  /**
   * Shares the selection of this editor, shows those of the others in it, and
   * watches it for input methods. Attach every editor that shows the model. The
   * result undoes it for this editor. That is not needed when an editor switches
   * to another model for a while, but it does no harm.
   */
  attach(editor: Editor): () => void {
    if (this.disposed) throw new Error("The binding was disposed of")
    const attached = this.editors.get(editor)
    if (attached) return attached

    const showsModel = () => editor.getModel() === this.model
    const endComposition = () => this.endComposition(editor)
    const onFocus = () => {
      if (!showsModel()) return
      this.active = editor
      this.publish()
    }
    const onLeave = () => {
      endComposition()
      if (this.active !== editor) return
      this.active = undefined
      this.withdraw()
    }
    const subscriptions = [
      editor.onDidCompositionStart(() => {
        if (!showsModel()) return
        this.composing.add(editor)
        this.undoManager.stopCapturing()
      }),
      // `editor.inComposition` is wrong after some of these.
      editor.onDidCompositionEnd(endComposition),
      editor.onDidBlurEditorText(endComposition),
      editor.onDidChangeModel(() => {
        if (!showsModel()) onLeave()
        else if (editor.hasTextFocus()) onFocus()
      }),
      editor.onDidFocusEditorText(onFocus),
      editor.onDidChangeCursorSelection(() => {
        if (this.active === editor) this.publish()
      }),
      editor.onDidDispose(() => detach()),
    ]
    if (this.carets) subscriptions.push(this.carets.attach(editor))

    const detach = () => {
      if (!this.editors.delete(editor)) return
      for (const subscription of subscriptions) subscription.dispose()
      onLeave()
    }
    this.editors.set(editor, detach)
    if (editor.hasTextFocus()) onFocus()
    return detach
  }

  /**
   * Can be called at any moment and more than once. Edits that are held go into
   * the model first. Text and model stay usable, and Monaco gets back its undo.
   */
  dispose(): void {
    if (this.disposed) return
    // A listener that ran before ours can call this in the middle of an edit.
    if (this.version !== this.model.getVersionId()) this.sendWholeText()
    this.flush()
    this.disposed = true
    boundModels.delete(this.model)

    this.text.unobserve(this.onShared)
    const doc = this.text.doc!
    doc.off("afterAllTransactions", this.settle)
    doc.off("destroy", this.disposeBound)
    for (const detach of [...this.editors.values()]) detach()
    for (const subscription of this.subscriptions) subscription.dispose()
    this.carets?.dispose()
    clearTimeout(this.releaseTimer)
    clearTimeout(this.longHoldTimer)
  }

  private readonly disposeBound = () => this.dispose()

  // ---- From the shared text to the editor ----

  private readonly onShared = (
    event: Y.YTextEvent,
    transaction: Y.Transaction
  ): void => {
    if (transaction.origin === this || this.disposed) return
    this.repairs.check(event.delta)
    if (this.unsure) return
    const edits = fromDelta(event.delta)
    // All that is new, without what the editor gets to see: formatting, and
    // text that is deleted already. Inside an emoji, that destroys it like any
    // other text there, but no edit says so.
    let hidden = textLength(this.held)
    this.held = hold(this.held, edits)
    hidden -= textLength(this.held)
    for (const [client, clock] of transaction.afterState) {
      hidden += clock - (transaction.beforeState.get(client) ?? 0)
    }
    if (hidden > 0) this.unsure = true
    this.carets?.shift(edits)
  }

  /** Runs after every change to the document, by anyone. */
  private readonly settle = (): void => {
    if (this.disposed) return
    if (!this.textDeleted && this.text._item?.deleted) {
      this.textDeleted = true
      this.withdraw()
      this.onTextDeleted?.()
      if (this.disposed) return
    }
    // This changes the text, and so calls `settle` for itself.
    if (!this.textDeleted) this.repairs.run()
    // Monaco has edits that it has not told us about yet. When it does, we get
    // here again.
    if (this.version !== this.model.getVersionId()) return
    if (!this.textDeleted) this.compare()

    if (this.held.length > 0) {
      if (this.composing.size > 0 || this.releaseTimer !== undefined) {
        this.longHoldTimer ??= setTimeout(this.releaseOthers, LONGEST_HOLD)
      } else if (this.inEvent) {
        // Monaco would misplace the caret if the text changed now.
        this.releaseSoon()
      } else this.flush()
    }
    if (this.unpublished) this.publish()
  }

  /** The safety net. If the two texts have come apart, the shared one wins. */
  private compare(): void {
    const expected = this.model.getValueLength(LF) + totalGrowth(this.held)
    const shared = this.text.length
    if (!this.unsure && expected === shared) return
    const isBug = !this.unsure
    this.unsure = false
    if (isBug) this.held = []
    const before = apply(this.held, this.model.getValue(LF))
    const missing = difference(before, readText(this.text))
    this.held = hold(this.held, missing)
    if (missing.length > 0) this.side = "near"
    this.carets?.reread()
    if (isBug) this.onMismatch?.({ expected, shared })
  }

  /** Rule 7: input methods and Monaco have work left when composing ends. */
  private releaseSoon(): void {
    clearTimeout(this.releaseTimer)
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined
      this.settle()
    }, 0)
  }

  private endComposition(editor: Editor): void {
    if (!this.composing.delete(editor)) return
    this.undoManager.stopCapturing()
    this.releaseSoon()
  }

  /**
   * Rule 14: edits on other lines go in while the user is still composing. Not
   * if they add or remove lines above: with a textarea, Monaco goes on drawing
   * at the old line number, and throws if there is no such line any more.
   */
  private readonly releaseOthers = (): void => {
    this.longHoldTimer = undefined
    const busy = [...this.composing].flatMap((editor) =>
      (editor.getSelections() ?? []).map((selection) => this.linesOf(selection))
    )
    const { released, held } = release(this.held, (edit) =>
      busy.some(
        ({ start, end }) =>
          edit.offset <= end &&
          (edit.offset + edit.length >= start || this.movesLines(edit))
      )
    )
    this.held = held
    this.write(released)
  }

  private movesLines({ offset, length, text }: Edit): boolean {
    const { startLineNumber, endLineNumber } = this.rangeOf(
      offset,
      offset + length
    )
    return text.split("\n").length - 1 !== endLineNumber - startLineNumber
  }

  private flush(): void {
    clearTimeout(this.longHoldTimer)
    this.longHoldTimer = undefined
    const edits = this.held
    this.held = []
    this.write(edits)
    this.side = "before"
  }

  /** Changes the model, and puts the carets where they belong. */
  private write(edits: Edits): void {
    if (edits.length === 0) return
    const whole = edits.map((edit) => this.withWholeCharacters(edit))
    const selections = new Map<Editor, Offsets[]>()
    const keptSteps: (() => void)[] = []
    for (const editor of this.editors.keys()) {
      if (editor.getModel() !== this.model) continue
      // Undo does end the step.
      if (this.side !== "after") keptSteps.push(keepStep(editor))
      const before = this.selectionsOf(editor)
      const after = before.map((offsets) => this.moveSelection(whole, offsets))
      selections.set(editor, after)
      if (this.side === "after" && editor === this.active && before[0]) {
        const at = nearestEnd(whole, before[0].head)
        if (at !== undefined) {
          const head = move(whole, at, "after")
          selections.set(editor, [{ anchor: head, head }])
        }
      }
    }

    this.ownChanges = whole.length < JOINED_EDITS ? whole.length : 1
    this.model.applyEdits(
      whole.map(({ offset, length, text }) => ({
        range: this.rangeOf(offset, offset + length),
        text,
      }))
    )
    for (const keep of keptSteps) keep()

    for (const [editor, wanted] of selections) {
      const now = this.selectionsOf(editor)
      const same =
        now.length === wanted.length &&
        now.every(
          ({ anchor, head }, i) =>
            anchor === wanted[i]!.anchor && head === wanted[i]!.head
        )
      if (!same) editor.setSelections(wanted.map((o) => this.selectionOf(o)))
      if (this.side === "after" && editor === this.active && wanted[0]) {
        editor.revealPositionInCenterIfOutsideViewport(
          this.model.getPositionAt(wanted[0].head)
        )
      }
    }
    this.carets?.draw()
    // The text next to the caret can be another one now.
    this.unpublished = true
  }

  /**
   * An empty caret stays before text that comes exactly at it, so that nobody
   * pushes it along. A selection keeps the text that it covered.
   */
  private moveSelection(edits: Edits, { anchor, head }: Offsets): Offsets {
    const { side } = this
    if (anchor === head || side === "near") {
      return {
        anchor: move(edits, anchor, side),
        head: move(edits, head, side),
      }
    }
    return {
      anchor: move(edits, anchor, anchor < head ? "after" : "before"),
      head: move(edits, head, head < anchor ? "after" : "before"),
    }
  }

  /**
   * If someone puts text between the two halves of an emoji, Yjs replaces both
   * halves by U+FFFD and does not say so. Do the same in the model. A range
   * that ends after a first half has to include what follows in any case,
   * because Monaco would widen it.
   */
  private withWholeCharacters({ offset, length, text }: Edit): Edit {
    const cutsStart = this.afterFirstHalf(offset) !== ""
    const rest = this.afterFirstHalf(offset + length)
    return {
      offset: offset - Number(cutsStart),
      length: length + Number(cutsStart) + rest.length,
      text: (cutsStart ? "\ufffd" : "") + replaceLoneHalves(text + rest),
    }
  }

  /** What follows in the line, if the character before is a first half. */
  private afterFirstHalf(offset: number): string {
    const { lineNumber, column } = this.model.getPositionAt(offset)
    const line = this.model.getLineContent(lineNumber)
    return /[\ud800-\udbff]/.test(line.charAt(column - 2))
      ? line.charAt(column - 1)
      : ""
  }

  // ---- From the editor to the shared text ----

  private readonly onModel = (event: ContentChange): void => {
    // A listener of the cursor can answer our edits with one of its own. Then
    // Monaco reports both in one event, and ours last.
    const count = event.changes.length - this.ownChanges
    const changes = event.changes.slice(0, count)
    this.ownChanges = 0
    this.version = event.versionId
    this.replaced ||= event.isFlush || event.eol !== "\n"
    if (!this.replaced) {
      const edits = changes.map(({ rangeOffset, rangeLength, text }) => ({
        offset: rangeOffset,
        length: rangeLength,
        text,
      }))
      if (edits.length > 0) this.send(edits)
      return
    }
    // Wait for the last event. Then the model's text is what it says.
    if (this.version !== this.model.getVersionId()) return
    if (this.model.getEOL() !== "\n") {
      // Leads back here, with LF.
      this.model.setEOL(LF_SEQUENCE)
      return
    }
    this.replaced = false
    this.sendWholeText()
  }

  private sendWholeText(): void {
    const text = this.model.getValue(LF)
    this.version = this.model.getVersionId()
    if (this.textDeleted) this.held = []
    // Nobody knows what the editor had before. So no held text gets lost, but
    // text whose deletion was held comes back.
    const length = this.text.length - totalGrowth(this.held)
    this.send([{ offset: 0, length, text }], true)
  }

  /**
   * Rule 9. The changes are in the order in which Monaco lists them, and each
   * has its offsets in the text after the one before.
   */
  private send(changes: Edits, isWhole = false): void {
    const [first] = changes
    const isLong = changes.length === 1 && first!.length >= LONG_EDIT
    if ((isWhole || isLong) && !this.textDeleted) changes = this.divide(first!)
    this.inEvent = true
    try {
      this.text.doc!.transact((transaction) => {
        // Inside a transaction of someone else, `onShared` also hears of these.
        if (transaction.origin !== this) this.unsure = true
        for (const change of changes) this.sendOne(change)
      }, this)
    } finally {
      this.inEvent = false
    }
  }

  /**
   * What really changed inside a long edit. Otherwise Replace All would take
   * the carets of the others, and what they are typing, to the end of it.
   */
  private divide({ offset, length, text }: Edit): Edits {
    const before = takeBack(this.held, readText(this.text))
    let place = offset
    // From the front, which is 50 times as fast for Yjs with 70,000 edits.
    return difference(before.slice(offset, offset + length), text).map(
      (edit) => {
        const moved = { ...edit, offset: place + edit.offset }
        place += edit.text.length - edit.length
        return moved
      }
    )
  }

  private sendOne(change: Edit): void {
    const { held, shared } = rebase(this.held, change)
    this.held = held
    if (this.textDeleted) return
    const text = replaceLoneHalves(change.text)
    // From the back, so that the offsets of the remaining ones stay right.
    for (const { offset, length, text: isTyped } of [...shared].reverse()) {
      // First the new text, because Yjs puts it after text that was deleted
      // there. If someone then types right before it, undo would bring the
      // deleted text back on the wrong side of theirs.
      if (isTyped) this.text.insert(offset, text)
      if (length > 0)
        this.text.delete(offset + (isTyped && text).length, length)
    }
    this.carets?.shift(shared)
    if (text !== change.text) {
      const { offset } = shared[0]!
      this.held = hold(this.held, [{ offset, length: text.length, text }])
    }
  }

  private readonly replay = (step: "undo" | "redo"): void => {
    // Rule 16: this would change the text under the input method.
    if (this.composing.size > 0 || this.textDeleted) return
    this.side = "after"
    try {
      this.undoManager[step]()
    } finally {
      this.side = "before"
    }
  }

  // ---- Selections ----

  /** Tells the others where the user is. */
  private publish(): void {
    const { awareness, active } = this
    // The offsets mean nothing before Monaco has told us about an edit.
    this.unpublished = this.version !== this.model.getVersionId()
    if (this.unpublished) return
    if (!awareness || !active || this.textDeleted) return
    // An editor without the focus must not hide the selection of the one that
    // has it, which can belong to another binding.
    const current = awareness.getLocalState()?.selection as unknown
    const isOurs = this.published !== undefined && current === this.published
    if (!isOurs && !active.hasTextFocus()) return
    const [selection] = this.selectionsOf(active)
    if (!selection) return

    const { anchor, head } = selection
    const positionOf = (offset: number, isStart: boolean) => {
      // The same sides as in `moveSelection`.
      const at = move(this.held, offset, isStart ? "after" : "before")
      return Y.relativePositionToJSON(
        Y.createRelativePositionFromTypeIndex(this.text, at, isStart ? 0 : -1)
      ) as object
    }
    const next = {
      anchor: positionOf(anchor, anchor < head),
      head: positionOf(head, head < anchor),
    }
    if (isOurs && JSON.stringify(next) === JSON.stringify(this.published))
      return
    this.published = next
    awareness.setLocalStateField("selection", next)
  }

  private withdraw(): void {
    const { awareness, published } = this
    this.published = undefined
    if (published && awareness?.getLocalState()?.selection === published) {
      awareness.setLocalStateField("selection", null)
    }
  }

  private selectionsOf(editor: Editor): Offsets[] {
    return (editor.getSelections() ?? []).map((selection) => ({
      anchor: this.model.getOffsetAt({
        lineNumber: selection.selectionStartLineNumber,
        column: selection.selectionStartColumn,
      }),
      head: this.model.getOffsetAt({
        lineNumber: selection.positionLineNumber,
        column: selection.positionColumn,
      }),
    }))
  }

  private selectionOf({ anchor, head }: Offsets): Selection {
    const start = this.model.getPositionAt(anchor)
    const position = this.model.getPositionAt(head)
    return {
      selectionStartLineNumber: start.lineNumber,
      selectionStartColumn: start.column,
      positionLineNumber: position.lineNumber,
      positionColumn: position.column,
    }
  }

  private rangeOf(from: number, to: number): Range {
    const start = this.model.getPositionAt(from)
    const end = this.model.getPositionAt(to)
    return {
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: end.column,
    }
  }

  /** The offsets where the lines of a selection start and end. */
  private linesOf(selection: Selection): { start: number; end: number } {
    const { selectionStartLineNumber: a, positionLineNumber: b } = selection
    const last = Math.max(a, b)
    return {
      start: this.model.getOffsetAt({ lineNumber: Math.min(a, b), column: 1 }),
      end: this.model.getOffsetAt({
        lineNumber: last,
        column: this.model.getLineMaxColumn(last),
      }),
    }
  }
}

/** A selection as offsets. `head` is the end that moves. */
interface Offsets {
  readonly anchor: number
  readonly head: number
}

/**
 * The end of the edit nearest to the caret, or undefined if the caret touches
 * one already. Undo moves a caret that is somewhere else to the change.
 */
function nearestEnd(edits: Edits, caret: number): number | undefined {
  let nearest: number | undefined
  let shortest = Infinity
  for (const { offset, length } of edits) {
    const distance = Math.max(offset - caret, caret - offset - length)
    if (distance <= 0) return undefined
    if (distance < shortest) {
      shortest = distance
      nearest = offset + length
    }
  }
  return nearest
}
