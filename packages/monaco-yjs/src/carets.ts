import type { Awareness } from "y-protocols/awareness"
import * as Y from "yjs"

import {
  parseAwarenessState,
  type AwarenessState,
  type SelectionPosition,
} from "./awareness.ts"
import { move, type Edits } from "./edits.ts"
import {
  ABOVE,
  BELOW,
  NEVER_GROWS,
  type ContentWidget,
  type Decoration,
  type Disposable,
  type Editor,
  type Model,
  type MouseEvent,
  type Position,
} from "./monaco.ts"

/** For how long a name shows after its owner typed or moved. */
const LABEL_TIME = 2000
/** How close the pointer must be to a caret to show the name, in pixels. */
const POINTER_DISTANCE = 4
/**
 * The most people who are drawn. More would slow the editor down, and one
 * person can pretend to be a thousand. Those who have been in the text for the
 * longest win, so that nobody can push them out by coming later.
 */
const MOST_PEOPLE = 50

interface Person {
  readonly user: AwarenessState["user"]
  readonly anchor: Y.RelativePosition
  readonly head: Y.RelativePosition
  /** The selection as received, to see if it changed. */
  readonly received: string
  /**
   * Offsets in the shared text, once the text they refer to has arrived. They
   * are kept up to date with `move`, because Yjs walks through the whole text
   * to look one up. That is too slow for everyone's caret at every key press.
   */
  place?: { anchor: number; head: number }
  /** `place` has to be looked up. */
  unread: boolean
  labelUntil: number
}

/**
 * Draws the carets and selections of the others.
 *
 * What they send is untrusted. Their colour picks one of six fixed classes, and
 * their name is set as text. Nothing else of it reaches the page.
 */
export class RemoteCarets {
  private readonly people = new Map<number, Person>()
  private readonly views = new Set<View>()
  /** How Yjs refers to this text. */
  private readonly self: Y.RelativePosition
  private frame: number | undefined
  private labelTimer: ReturnType<typeof setTimeout> | undefined
  private readonly text: Y.Text
  private readonly model: Model
  private readonly awareness: Awareness
  private readonly toEditor: (offset: number) => number

  /** `toEditor` turns an offset in the shared text into one in the model. */
  constructor(
    text: Y.Text,
    model: Model,
    awareness: Awareness,
    toEditor: (offset: number) => number
  ) {
    this.text = text
    this.model = model
    this.awareness = awareness
    this.toEditor = toEditor
    this.self = Y.createRelativePositionFromTypeIndex(text, 0, -1)
    for (const id of awareness.getStates().keys()) this.read(id, 0)
    awareness.on("change", this.onAwareness)
  }

  attach(editor: Editor): Disposable {
    const view = new View(editor, this.model, this.draw)
    this.views.add(view)
    this.draw()
    return {
      dispose: () => {
        this.views.delete(view)
        view.dispose()
      },
    }
  }

  /** The shared text changed. */
  shift(edits: Edits): void {
    for (const person of this.people.values()) {
      if (!person.place) continue
      const { anchor, head } = person.place
      person.place = {
        anchor: move(edits, anchor, sideOf(person.anchor)),
        head: move(edits, head, sideOf(person.head)),
      }
    }
    this.draw()
  }

  /** The shared text changed in a way that `shift` was not told about. */
  reread(): void {
    for (const person of this.people.values()) person.unread = true
    this.draw()
  }

  /** Draws in the next frame, however often this is called before it. */
  readonly draw = (): void => {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = undefined
      this.drawNow()
    })
  }

  dispose(): void {
    this.awareness.off("change", this.onAwareness)
    for (const view of this.views) view.dispose()
    this.views.clear()
    this.people.clear()
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    clearTimeout(this.labelTimer)
  }

  private readonly onAwareness = (
    changes: Record<"added" | "updated" | "removed", number[]>
  ): void => {
    const labelUntil = performance.now() + LABEL_TIME
    for (const id of Object.values(changes).flat()) this.read(id, labelUntil)
    this.draw()
  }

  private read(id: number, labelUntil: number): void {
    if (id === this.awareness.clientID) return
    const state = parseAwarenessState(this.awareness.getStates().get(id))
    const selection = state?.selection
    if (
      !selection ||
      !this.isInThisText(selection.anchor) ||
      !this.isInThisText(selection.head)
    ) {
      this.people.delete(id)
      return
    }
    const before = this.people.get(id)
    const received = JSON.stringify(selection)
    const same = before?.received === received
    this.people.set(id, {
      user: state.user,
      anchor: Y.createRelativePositionFromJSON(selection.anchor),
      head: Y.createRelativePositionFromJSON(selection.head),
      received,
      place: before?.place,
      unread: !same || before.unread,
      labelUntil: same ? before.labelUntil : labelUntil,
    })
  }

  /**
   * Checked before Yjs sees a position, because it would add a shared type to
   * the document for any `tname` that it is asked about.
   */
  private isInThisText({ type, tname }: SelectionPosition): boolean {
    return (
      Y.compareIDs((type ?? null) as Y.ID | null, this.self.type) &&
      (tname ?? null) === this.self.tname
    )
  }

  private look(position: Y.RelativePosition): number | undefined {
    const found = Y.createAbsolutePositionFromRelativePosition(
      position,
      this.text.doc!,
      false
    )
    if (found?.type !== this.text) return undefined
    return Math.min(found.index, this.text.length)
  }

  private drawNow(): void {
    const now = performance.now()
    const carets: Caret[] = []
    let nextChange = Infinity
    for (const [id, person] of this.people) {
      if (person.unread) {
        const anchor = this.look(person.anchor)
        const head = this.look(person.head)
        // Otherwise the text they refer to is still on its way.
        if (anchor !== undefined && head !== undefined) {
          person.place = { anchor, head }
          person.unread = false
        }
      }
      if (!person.place) continue
      if (carets.length === MOST_PEOPLE) break
      const labelled = person.labelUntil > now
      if (labelled) nextChange = Math.min(nextChange, person.labelUntil)
      carets.push({
        id,
        user: person.user,
        anchor: this.positionOf(person.place.anchor),
        head: this.positionOf(person.place.head),
        labelled,
      })
    }
    for (const view of this.views) view.draw(carets)

    clearTimeout(this.labelTimer)
    if (nextChange < Infinity) {
      this.labelTimer = setTimeout(this.draw, nextChange - now)
    }
  }

  private positionOf(offset: number): Position {
    return this.model.getPositionAt(this.toEditor(offset))
  }
}

const sideOf = ({ assoc }: Y.RelativePosition) =>
  assoc < 0 ? "before" : "after"

/** One person's selection, where the editor shows it. */
interface Caret {
  readonly id: number
  readonly user: AwarenessState["user"]
  readonly anchor: Position
  readonly head: Position
  readonly labelled: boolean
}

let views = 0

/** The carets in one editor. */
class View implements Disposable {
  private readonly name = `remote-caret-${++views}`
  private readonly decorations: ReturnType<
    Editor["createDecorationsCollection"]
  >
  private carets: readonly Caret[] = []
  private readonly labels = new Map<number, Label>()
  private pointedAt: number | undefined
  private readonly subscriptions: Disposable[]
  private readonly editor: Editor
  private readonly model: Model

  constructor(editor: Editor, model: Model, redraw: () => void) {
    this.editor = editor
    this.model = model
    this.decorations = editor.createDecorationsCollection()
    const point = (id: number | undefined) => {
      if (id === this.pointedAt) return
      this.pointedAt = id
      redraw()
    }
    this.subscriptions = [
      editor.onMouseMove((event) => point(this.caretAt(event))),
      editor.onMouseLeave(() => point(undefined)),
      editor.onDidChangeModel(redraw),
    ]
  }

  draw(carets: readonly Caret[]): void {
    this.carets = this.editor.getModel() === this.model ? carets : []
    this.decorations.set(this.carets.flatMap(decorate))

    const labelled = this.carets.filter(
      ({ id, labelled }) => labelled || id === this.pointedAt
    )
    const ids = new Set(labelled.map(({ id }) => id))
    for (const [id, label] of this.labels) {
      if (ids.has(id)) continue
      this.editor.removeContentWidget(label)
      this.labels.delete(id)
    }
    for (const caret of labelled) {
      const label = this.labels.get(caret.id)
      if (label) {
        if (label.show(caret)) this.editor.layoutContentWidget(label)
      } else {
        const added = new Label(`${this.name}-${caret.id}`, caret)
        this.labels.set(caret.id, added)
        this.editor.addContentWidget(added)
      }
    }
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose()
    this.decorations.clear()
    for (const label of this.labels.values()) {
      this.editor.removeContentWidget(label)
    }
    this.labels.clear()
  }

  /** Whose caret the pointer is on. */
  private caretAt({ event, target }: MouseEvent): number | undefined {
    const line = target.position?.lineNumber
    const box = this.editor.getDomNode()?.getBoundingClientRect()
    if (line === undefined || !box) return undefined
    const x = event.posx - window.scrollX - box.left
    return this.carets.find(({ head }) => {
      if (head.lineNumber !== line) return false
      const at = this.editor.getScrolledVisiblePosition(head)
      return at !== null && Math.abs(at.left - x) <= POINTER_DISTANCE
    })?.id
  }
}

function decorate({ user, anchor, head }: Caret): Decoration[] {
  const colour = `remote-color-${user.color}`
  const at = (from: Position, to: Position) => ({
    startLineNumber: from.lineNumber,
    startColumn: from.column,
    endLineNumber: to.lineNumber,
    endColumn: to.column,
  })
  const caret = {
    range: at(head, head),
    options: {
      stickiness: NEVER_GROWS,
      beforeContentClassName: `remote-caret ${colour}`,
    },
  }
  const forwards =
    anchor.lineNumber < head.lineNumber ||
    (anchor.lineNumber === head.lineNumber && anchor.column < head.column)
  const range = forwards ? at(anchor, head) : at(head, anchor)
  if (anchor.lineNumber === head.lineNumber && anchor.column === head.column) {
    return [caret]
  }
  const selection = {
    range,
    options: {
      stickiness: NEVER_GROWS,
      className: `remote-selection ${colour}`,
      // Shows the empty lines in a selection.
      showIfCollapsed: true,
    },
  }
  return [selection, caret]
}

/**
 * A name. Monaco puts it above the line, or below if there is no room, and
 * moves it sideways to keep it in the editor.
 */
class Label implements ContentWidget {
  private readonly id: string
  private readonly box = document.createElement("div")
  private readonly label = document.createElement("div")
  private position!: Position

  constructor(id: string, caret: Caret) {
    this.id = id
    // Two elements, because Monaco sets its own limit on the outer one's width.
    this.box.className = "remote-label-box"
    this.box.setAttribute("aria-hidden", "true")
    this.label.dir = "auto"
    this.box.append(this.label)
    this.show(caret)
  }

  /** Returns whether Monaco has to place it again. */
  show({ user, head }: Caret): boolean {
    const className = `remote-label remote-color-${user.color}`
    const changed =
      this.position?.lineNumber !== head.lineNumber ||
      this.position.column !== head.column ||
      this.label.textContent !== user.name
    if (this.label.className !== className) this.label.className = className
    if (this.label.textContent !== user.name) {
      this.label.textContent = user.name
    }
    this.position = head
    return changed
  }

  getId() {
    return this.id
  }
  getDomNode() {
    return this.box
  }
  getPosition() {
    return { position: this.position, preference: [ABOVE, BELOW] }
  }
}
