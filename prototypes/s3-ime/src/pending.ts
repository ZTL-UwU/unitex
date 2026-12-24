import Delta from "quill-delta";

/** One change in the order Monaco lists them: positions refer to the text after the previous change. */
export type Change = { offset: number; length: number; text: string };

/** One edit against a fixed text. `offset` never overlaps with another edit in the same list. */
export type Edit = { offset: number; length: number; text: string };

/**
 * Remote edits that are in the shared text but not yet in the editor's text.
 *
 * Invariant: shared text = editor text + `delta`.
 */
export class Pending {
  delta = new Delta();

  get empty(): boolean {
    return this.delta.ops.length === 0;
  }

  /** The shared text changed by `delta`, which is written against the shared text before the change. */
  addRemote(delta: Delta): void {
    this.delta = this.delta.compose(delta).chop();
  }

  /**
   * The editor's text changed. Returns the same change written against the shared text, back
   * to front. It is more than one edit if remote text sits inside the replaced range.
   *
   * If a remote insert sits at the same place, a plain insert goes before it, because the caret
   * is not pushed along by remote text. A replacement goes after it: the remote text was put
   * before the text that is now being replaced, as when a composition updates its text.
   */
  addLocal(change: Change): Edit[] {
    const local = new Delta()
      .retain(change.offset)
      .delete(change.length)
      .insert(change.text);
    const remoteFirst = change.length > 0;
    const shared = this.delta.transform(local, remoteFirst);
    this.delta = local.transform(this.delta, !remoteFirst).chop();
    return toEdits(shared).reverse();
  }

  /** Editor offset to shared offset, for publishing the local caret. Stays before remote text at the caret. */
  toShared(offset: number): number {
    return this.delta.transformPosition(offset, true);
  }

  /** Shared offset to editor offset, for drawing remote carets while edits are held. */
  toEditor(offset: number): number {
    let shared = 0;
    let editor = 0;
    for (const op of this.delta.ops) {
      if (typeof op.insert === "string") {
        if (offset <= shared + op.insert.length) return editor;
        shared += op.insert.length;
      } else if (op.delete) {
        editor += op.delete;
      } else if (typeof op.retain === "number") {
        if (offset <= shared + op.retain) return editor + offset - shared;
        shared += op.retain;
        editor += op.retain;
      }
    }
    return editor + offset - shared;
  }

  /** Removes and returns the held edits, written against the editor's text. */
  take(): Edit[] {
    const edits = toEdits(this.delta);
    this.delta = new Delta();
    return edits;
  }

  /** Like `take`, but only for edits that stay clear of `[from, to]`. The rest stay held. */
  takeOutside(from: number, to: number): Edit[] {
    const edits = toEdits(this.delta);
    const clear = edits.filter((e) => e.offset + e.length < from || e.offset > to);
    const touching = edits.filter((e) => !(e.offset + e.length < from || e.offset > to));
    this.delta = toDelta(clear).transform(toDelta(touching), false).chop();
    return clear;
  }
}

function toEdits(delta: Delta): Edit[] {
  const edits: Edit[] = [];
  let offset = 0;
  let current: Edit | null = null;
  for (const op of delta.ops) {
    if (typeof op.retain === "number") {
      offset += op.retain;
      current = null;
      continue;
    }
    if (!current) edits.push((current = { offset, length: 0, text: "" }));
    if (typeof op.insert === "string") current.text += op.insert;
    else if (op.delete) {
      current.length += op.delete;
      offset += op.delete;
    }
  }
  return edits;
}

function toDelta(edits: Edit[]): Delta {
  const delta = new Delta();
  let at = 0;
  for (const e of edits) {
    delta.retain(e.offset - at).insert(e.text).delete(e.length);
    at = e.offset + e.length;
  }
  return delta;
}

