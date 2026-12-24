import * as Y from "yjs";
import type * as monaco from "monaco-editor";
import Delta from "quill-delta";
import { Pending, type Edit } from "./pending.ts";

export type Policy =
  /** Apply remote edits at once and put the caret back. */
  | "immediate"
  /** Apply remote edits at once and leave the caret to Monaco, as y-monaco does. */
  | "immediate-raw"
  /** Hold all remote edits while the user composes. */
  | "hold"
  /** Hold only remote edits that touch the line being composed on. */
  | "hold-line";

export type Options = {
  policy: Policy;
  /** When held edits go in after a composition ends. */
  release: "sync" | "task";
  /** After this many ms, held edits that stay clear of the composing lines go in anyway. */
  maxHold: number;
  /** Make each composition exactly one undo step. */
  groupUndo: boolean;
  log?: (type: string, detail?: unknown) => void;
};

/** Just enough of a Monaco binding to answer spike S3. Not for production. */
export class SpikeBinding {
  readonly pending = new Pending();
  readonly undoManager: Y.UndoManager;
  readonly options: Options;
  private readonly text: Y.Text;
  private readonly model: monaco.editor.ITextModel;
  private readonly editors = new Map<monaco.editor.ICodeEditor, monaco.IDisposable[]>();
  private readonly composing = new Set<monaco.editor.ICodeEditor>();
  private readonly subscriptions: monaco.IDisposable[] = [];
  private applying = false;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private maxHoldTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(text: Y.Text, model: monaco.editor.ITextModel, options: Options) {
    this.text = text;
    this.model = model;
    this.options = options;
    model.setValue(text.toString());
    text.observe(this.onShared);
    this.undoManager = new Y.UndoManager(text, {
      trackedOrigins: new Set([this]),
      // Monaco decides where an undo step ends, so time must not.
      captureTimeout: Number.MAX_SAFE_INTEGER,
    });
    const own = model as unknown as Record<string, unknown>;
    own.undo = () => {
      // It would change the text under the input method. The user can undo once the word is done.
      if (this.composing.size) return;
      this.flush("undo");
      this.undoManager.undo();
    };
    own.redo = () => {
      // It would change the text under the input method. The user can undo once the word is done.
      if (this.composing.size) return;
      this.flush("redo");
      this.undoManager.redo();
    };
    own.canUndo = () => this.undoManager.canUndo();
    own.canRedo = () => this.undoManager.canRedo();
    const push = model.pushStackElement.bind(model);
    own.pushStackElement = () => {
      push();
      options.log?.("pushStackElement");
      // A remote edit during a composition makes Monaco end the undo step in the middle of a word.
      if (!(options.groupUndo && this.composing.size)) this.undoManager.stopCapturing();
    };
    this.subscriptions.push(
      model.onDidChangeContent(this.onModel),
      model.onWillDispose(() => this.dispose()),
    );
  }

  attach(editor: monaco.editor.ICodeEditor): void {
    const { options } = this;
    const end = (reason: string) => () => {
      if (!this.composing.delete(editor)) return;
      this.options.log?.("composition over", { reason, inComposition: editor.inComposition });
      if (options.groupUndo) this.undoManager.stopCapturing();
      this.scheduleRelease(reason);
    };
    this.editors.set(editor, [
      editor.onDidCompositionStart(() => {
        if (editor.getModel() !== this.model) return;
        this.composing.add(editor);
        if (options.groupUndo) this.undoManager.stopCapturing();
      }),
      editor.onDidCompositionEnd(end("compositionend")),
      editor.onDidBlurEditorText(end("blur")),
      editor.onDidChangeModel(end("model changed")),
      editor.onDidDispose(() => {
        end("editor disposed")();
        this.detach(editor);
      }),
    ]);
  }

  detach(editor: monaco.editor.ICodeEditor): void {
    this.editors.get(editor)?.forEach((d) => d.dispose());
    this.editors.delete(editor);
  }

  get holding(): boolean {
    return !this.pending.empty;
  }

  /** Puts all held edits into the editor now, even during a composition. */
  flush(reason: string): void {
    clearTimeout(this.releaseTimer);
    clearTimeout(this.maxHoldTimer);
    this.releaseTimer = this.maxHoldTimer = undefined;
    if (this.pending.empty || this.disposed) return;
    this.options.log?.("release", { reason });
    this.applyToModel(this.pending.take());
  }

  dispose(): void {
    if (this.disposed) return;
    if (!this.model.isDisposed()) this.flush("binding disposed");
    this.disposed = true;
    clearTimeout(this.releaseTimer);
    clearTimeout(this.maxHoldTimer);
    this.text.unobserve(this.onShared);
    this.undoManager.destroy();
    for (const editor of [...this.editors.keys()]) this.detach(editor);
    this.subscriptions.forEach((d) => d.dispose());
  }

  private scheduleRelease(reason: string): void {
    if (this.composing.size) return;
    if (this.options.release === "sync") return this.flush(reason);
    clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined;
      // A new composition began before the timer ran. Its own end releases the edits.
      if (!this.composing.size) this.flush(reason);
    }, 0);
  }

  private readonly onShared = (event: Y.YTextEvent, transaction: Y.Transaction) => {
    if (transaction.origin === this) return;
    this.pending.addRemote(new Delta(event.delta as never));
    const { policy, maxHold } = this.options;
    // A release that is due but has not run still counts as holding, to keep edits in order.
    const busy = this.composing.size > 0 || this.releaseTimer !== undefined;
    if (!busy || policy === "immediate" || policy === "immediate-raw") return this.flush("remote");
    if (policy === "hold-line") {
      for (const editor of this.composing) this.flushOutsideLines(editor);
    }
    this.armMaxHold();
  };

  private armMaxHold(): void {
    if (this.pending.empty || this.maxHoldTimer !== undefined || !Number.isFinite(this.options.maxHold)) return;
    this.maxHoldTimer = setTimeout(() => {
      this.maxHoldTimer = undefined;
      for (const editor of this.composing) this.flushOutsideLines(editor);
      this.armMaxHold();
    }, this.options.maxHold);
  }

  private flushOutsideLines(editor: monaco.editor.ICodeEditor): void {
    const selections = editor.getSelections();
    if (!selections?.length) return;
    const first = Math.min(...selections.map((s) => s.startLineNumber));
    const last = Math.max(...selections.map((s) => s.endLineNumber));
    const from = this.model.getOffsetAt({ lineNumber: first, column: 1 });
    const to = this.model.getOffsetAt({ lineNumber: last, column: this.model.getLineMaxColumn(last) });
    const edits = this.pending.takeOutside(from, to);
    if (edits.length) {
      this.options.log?.("partial release", edits.length);
      this.applyToModel(edits);
    }
  }

  private readonly onModel = (event: monaco.editor.IModelContentChangedEvent) => {
    if (this.applying) return;
    this.options.log?.("model change", event.changes.map((c) => [c.rangeOffset, c.rangeLength, c.text]));
    this.text.doc!.transact(() => {
      for (const c of event.changes) {
        const edits = this.pending.addLocal({ offset: c.rangeOffset, length: c.rangeLength, text: c.text });
        for (const e of edits) {
          if (e.length) this.text.delete(e.offset, e.length);
          if (e.text) this.text.insert(e.offset, e.text);
        }
      }
    }, this);
  };

  private applyToModel(edits: Edit[]): void {
    const { model } = this;
    const position = (offset: number) => model.getPositionAt(offset);
    const saved = [...this.editors.keys()]
      .filter((editor) => editor.getModel() === model)
      .map((editor) => ({
        editor,
        selections: (editor.getSelections() ?? []).map((s) => ({
          anchor: model.getOffsetAt({ lineNumber: s.selectionStartLineNumber, column: s.selectionStartColumn }),
          head: model.getOffsetAt({ lineNumber: s.positionLineNumber, column: s.positionColumn }),
        })),
      }));
    this.applying = true;
    try {
      model.applyEdits(
        edits.map((e) => {
          const start = position(e.offset);
          const end = position(e.offset + e.length);
          return {
            range: {
              startLineNumber: start.lineNumber,
              startColumn: start.column,
              endLineNumber: end.lineNumber,
              endColumn: end.column,
            },
            text: e.text,
          };
        }),
      );
    } finally {
      this.applying = false;
    }
    if (this.options.policy === "immediate-raw") return;
    for (const { editor, selections } of saved) {
      if (!selections.length) continue;
      const next = selections.map(({ anchor, head }) => {
        // An empty caret stays before text inserted at it. A selection keeps the text it covers.
        const startStays = anchor === head;
        const a = position(move(edits, anchor, startStays || anchor > head));
        const h = position(move(edits, head, startStays || head > anchor));
        return {
          selectionStartLineNumber: a.lineNumber,
          selectionStartColumn: a.column,
          positionLineNumber: h.lineNumber,
          positionColumn: h.column,
        };
      });
      const now = editor.getSelections() ?? [];
      const same = now.length === next.length && now.every((s, i) =>
        s.selectionStartLineNumber === next[i]!.selectionStartLineNumber &&
        s.selectionStartColumn === next[i]!.selectionStartColumn &&
        s.positionLineNumber === next[i]!.positionLineNumber &&
        s.positionColumn === next[i]!.positionColumn);
      if (!same) editor.setSelections(next);
    }
  }
}

/** Where `offset` ends up after `edits`. With `stay`, text inserted exactly there does not push it. */
function move(edits: Edit[], offset: number, stay: boolean): number {
  let shift = 0;
  for (const e of edits) {
    if (e.offset > offset || (e.offset === offset && stay)) break;
    if (offset < e.offset + e.length) {
      return e.offset + shift;
    }
    shift += e.text.length - e.length;
  }
  return offset + shift;
}
