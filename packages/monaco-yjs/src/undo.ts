import type * as Y from "yjs"

import type { Disposable, Editor, Model } from "./monaco.ts"

export interface UndoOptions {
  readonly model: Model
  readonly undoManager: Y.UndoManager
  /** The origin of the transactions with the user's edits. */
  readonly origin: object
  /** Undo and redo do nothing while this is false. */
  readonly isOn: () => boolean
  /** The user is composing text. */
  readonly isComposing: () => boolean
  readonly replay: (step: "undo" | "redo") => void
}

/**
 * Makes Monaco undo with Yjs, which takes back only the user's own edits.
 * Monaco's commands and keys all call these methods of the model.
 */
export function replaceUndo(options: UndoOptions): Disposable {
  const { model, undoManager, origin, isOn, isComposing, replay } = options
  const giveBack = setUp(undoManager)
  undoManager.addTrackedOrigin(origin)

  const pushStackElement = model.pushStackElement.bind(model)
  const popStackElement = model.popStackElement.bind(model)
  const restore = replaceMethods(model, {
    undo: () => replay("undo"),
    redo: () => replay("redo"),
    canUndo: () => isOn() && undoManager.canUndo(),
    canRedo: () => isOn() && undoManager.canRedo(),
    // Rule 15: a composition is one step, whatever Monaco says meanwhile.
    pushStackElement: () => {
      pushStackElement()
      if (!isComposing()) undoManager.stopCapturing()
    },
    // Adds the next edit to the last step. This is how Yjs knows it is open.
    popStackElement: () => {
      popStackElement()
      if (!isComposing()) undoManager.lastChange = Date.now()
    },
  })
  return {
    dispose: () => {
      restore()
      undoManager.removeTrackedOrigin(origin)
      giveBack()
    },
  }
}

/** How many bindings use an undo manager, and what puts its settings back. */
const inUse = new WeakMap<
  Y.UndoManager,
  { bindings: number; readonly restore: () => void }
>()

/**
 * Sets an undo manager up for Monaco. Several bindings can share one, such as
 * two views of a file while one replaces the other. The last one that is done
 * with it puts the app's own settings back.
 */
function setUp(undoManager: Y.UndoManager): () => void {
  let use = inUse.get(undoManager)
  if (!use) {
    const { captureTimeout, captureTransaction } = undoManager
    // Monaco says where a step ends, however long the user pauses.
    undoManager.captureTimeout = Infinity
    // By default Yjs would also undo remote updates that name no origin.
    undoManager.captureTransaction = (transaction) =>
      transaction.local && captureTransaction(transaction)
    const restore = () => {
      inUse.delete(undoManager)
      Object.assign(undoManager, { captureTimeout, captureTransaction })
    }
    use = { bindings: 0, restore }
    inUse.set(undoManager, use)
  }
  const { restore } = use
  use.bindings++
  return () => {
    if (--use.bindings === 0) restore()
  }
}

/** Not in Monaco's types. Its linked editing uses it for the same purpose. */
interface ViewModel {
  getPrevEditOperationType(): number
  setPrevEditOperationType(type: number): void
}

/**
 * Call it before an edit that is not the user's, and the result after it. Then
 * the user's next key belongs to the same undo step as if nothing had happened.
 *
 * To see where a step ends, Monaco compares each key with the last one: a
 * letter, a space, or one that deletes. Any edit from elsewhere makes it forget
 * the last one, so that with others typing, every key would be a step.
 */
export function keepStep(editor: Editor): () => void {
  const { _getViewModel } = editor as { _getViewModel?(): ViewModel | null }
  const viewModel = _getViewModel?.call(editor)
  const last = viewModel?.getPrevEditOperationType()
  return () => {
    if (last !== undefined) viewModel!.setPrevEditOperationType(last)
  }
}

/** Returns a function that puts the original methods back. */
function replaceMethods(model: Model, methods: Partial<Model>): () => void {
  const originals = Object.keys(methods).map(
    (name) => [name, Object.getOwnPropertyDescriptor(model, name)] as const
  )
  Object.assign(model, methods)
  return () => {
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(model, name, original)
      else Reflect.deleteProperty(model, name)
    }
  }
}
