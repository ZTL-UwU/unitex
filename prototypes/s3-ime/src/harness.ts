import { connect, createClient, destroyClient, inputOf, monaco, startState, Y, type Client } from "./clients.ts";
import type { Options, Policy } from "./binding.ts";

let a: Client | undefined;
let b: Client | undefined;
let log: { t: number; type: string; detail?: unknown }[] = [];
const note = (type: string, detail?: unknown) => log.push({ t: Math.round(performance.now()), type, detail });

const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

const api = {
  monaco,
  Y,
  get a() { return a!; },
  get b() { return b!; },
  note,

  editContextSupported: typeof (globalThis as { EditContext?: unknown }).EditContext === "function",

  /** `|` in the text marks the local caret. */
  async setup(text: string, editContext: boolean | undefined, policy: Policy, extra: Partial<Options> = {}) {
    if (a) destroyClient(a);
    if (b) destroyClient(b);
    document.getElementById("a")!.replaceChildren();
    document.getElementById("b")!.replaceChildren();
    log = [];
    const caret = text.indexOf("|");
    const start = startState(text.replace("|", ""));
    const options: Options = { policy, release: "task", maxHold: Infinity, groupUndo: true, log: note, ...extra };
    a = createClient(document.getElementById("a")!, start, editContext as boolean, options);
    b = createClient(document.getElementById("b")!, start, editContext as boolean, { ...options, log: undefined });
    connect(a.doc, b.doc);
    a.editor.setPosition(a.model.getPositionAt(caret));
    a.editor.focus();
    await frame();
    const { kind, target } = inputOf(a.editor);
    for (const type of ["compositionstart", "compositionupdate", "compositionend", "textupdate", "beforeinput", "input", "blur"]) {
      target?.addEventListener(type, (e) => {
        const event = e as InputEvent & { text?: string };
        note(`dom ${type}`, event.data ?? event.text);
      }, true);
    }
    a.editor.onKeyDown(({ browserEvent: e }) => note("keydown", [e.key, e.keyCode, e.isComposing]));
    a.editor.onDidCompositionStart(() => note("monaco start"));
    a.editor.onDidCompositionEnd(() => note("monaco end", a!.model.getValue()));
    log = [];
    return kind;
  },

  /** A remote edit made in the other client's editor. Offsets are in that client's text. */
  remote(offset: number, length: number, text: string) {
    const m = b!.model;
    const s = m.getPositionAt(offset);
    const e = m.getPositionAt(offset + length);
    note("remote edit", [offset, length, text]);
    b!.editor.executeEdits("remote", [{
      range: new monaco.Range(s.lineNumber, s.column, e.lineNumber, e.column),
      text,
      forceMoveMarkers: true,
    }]);
  },

  state() {
    const offset = a!.model.getOffsetAt(a!.editor.getPosition()!);
    return {
      a: a!.model.getValue(),
      shared: a!.text.toString(),
      b: b!.model.getValue(),
      caret: offset,
      selectionEmpty: a!.editor.getSelection()!.isEmpty(),
      holding: a!.binding.holding,
      inComposition: a!.editor.inComposition,
      log,
    };
  },
  frame,
};
export type Api = typeof api;
(window as unknown as { s3: Api }).s3 = api;
