import * as Y from "yjs"

import { OBJECT } from "./edits.ts"

/** The text as `edits.ts` counts it, with one character for each object. */
export function readText(text: Y.Text): string {
  const plain = text.toString()
  if (plain.length === text.length) return plain
  const delta = text.toDelta() as { insert: unknown }[]
  return delta
    .map(({ insert }) => (typeof insert === "string" ? insert : OBJECT))
    .join("")
}

/**
 * Removes what a source file cannot have: carriage returns and embedded
 * objects. Our clients never write them, but a collaborator can. Formatting
 * stays, as it is invisible and changes no offsets.
 *
 * Every client that has the text open repairs it, often at the same moment.
 * Deleting is safe then, because deleting one thing twice is the same as once.
 * That covers objects, and CRLF, which loses its CR. Only a CR without LF needs
 * an insert, and then several clients add a line break each. All but the last
 * of those are deleted again. It is the last for everyone, so one always stays.
 */
export class Repairs {
  private needed = true
  /** The carriage returns that this client replaced. */
  private readonly replaced: Y.ID[] = []
  private readonly text: Y.Text

  constructor(text: Y.Text) {
    this.text = text
  }

  /** Looks at a change that someone else made. */
  check(delta: Y.YTextEvent["delta"]): void {
    this.needed ||= delta.some(
      ({ insert }) =>
        insert !== undefined &&
        (typeof insert !== "string" ||
          insert.includes("\r") ||
          (this.replaced.length > 0 && insert.includes("\n")))
    )
  }

  /** Changes the text if `check` found a reason to. Not for an observer. */
  run(): void {
    if (!this.needed) return
    this.needed = false
    const plain = this.text.toString()
    const objects = plain.length < this.text.length
    if (!objects && !plain.includes("\r") && this.replaced.length === 0) return
    this.text.doc!.transact((transaction) => {
      if (objects) this.removeObjects(transaction)
      this.replaceCarriageReturns()
      this.removeSpareLineBreaks(transaction)
    }, this)
  }

  private removeObjects(transaction: Y.Transaction): void {
    for (let item = this.text._start; item; item = item.right) {
      if (item.countable && !(item.content instanceof Y.ContentString)) {
        this.remove(item, transaction)
      }
    }
  }

  /** Removes just this, wherever it is. */
  private remove(item: Y.Item, transaction: Y.Transaction): void {
    item.delete(transaction)
    // Yjs remembers some offsets here, which are wrong now.
    if (this.text._searchMarker) this.text._searchMarker.length = 0
  }

  private replaceCarriageReturns(): void {
    const all = this.text.toString()
    // From the back, so that the offsets of the remaining ones stay right.
    let at = all.lastIndexOf("\r")
    while (at >= 0) {
      if (all[at + 1] !== "\n") {
        this.replaced.push(
          Y.createRelativePositionFromTypeIndex(this.text, at).item!
        )
        // Before the CR and not after it, so that its ID leads to the line
        // break. The first character is a mark, see `isRepair`.
        this.text.insert(at, "\r")
        this.text.insert(at, "\n")
        this.text.delete(at + 1, 2)
      } else this.text.delete(at, 1)
      at = at === 0 ? -1 : all.lastIndexOf("\r", at - 1)
    }
  }

  private removeSpareLineBreaks(transaction: Y.Transaction): void {
    const { store } = this.text.doc!
    for (const id of this.replaced) {
      const cr = Y.getItem(store, id)
      let kept = false
      let item = cr instanceof Y.Item ? cr.left : null
      for (; item && !contains(item, cr.origin); item = item.left) {
        if (item.deleted || !isRepair(store, item, id)) continue
        if (kept) this.remove(item, transaction)
        kept = true
      }
    }
  }
}

/**
 * Whether this is a line break that replaced this CR. Someone without this
 * binding can have typed other ones right before the CR, and those have to
 * stay. So ours have a mark: they were put before a character that the same
 * client had just written before the CR, and that is deleted.
 */
function isRepair(store: Y.Doc["store"], item: Y.Item, cr: Y.ID): boolean {
  const { id, rightOrigin, content } = item
  if (!(content instanceof Y.ContentString) || content.str !== "\n")
    return false
  if (rightOrigin?.client !== id.client || rightOrigin.clock !== id.clock - 1) {
    return false
  }
  const mark = Y.getItem(store, rightOrigin)
  return mark.deleted && Y.compareIDs((mark as Y.Item).rightOrigin, cr)
}

function contains(item: Y.Item, id: Y.ID | null): boolean {
  return (
    id !== null &&
    item.id.client === id.client &&
    item.id.clock <= id.clock &&
    id.clock < item.id.clock + item.length
  )
}
