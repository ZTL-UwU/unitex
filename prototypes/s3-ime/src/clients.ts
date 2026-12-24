import * as Y from "yjs";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import { SpikeBinding, type Options } from "./binding.ts";

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };

export type Client = {
  doc: Y.Doc;
  text: Y.Text;
  model: monaco.editor.ITextModel;
  editor: monaco.editor.IStandaloneCodeEditor;
  binding: SpikeBinding;
};

export function createClient(
  host: HTMLElement,
  start: Uint8Array,
  editContext: boolean,
  options: Options,
): Client {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, start);
  const text = doc.getText("main");
  const model = monaco.editor.createModel("", "plaintext");
  const editor = monaco.editor.create(host, {
    model,
    editContext,
    automaticLayout: true,
    minimap: { enabled: false },
    fontSize: 16,
    wordWrap: "on",
  });
  const binding = new SpikeBinding(text, model, options);
  binding.attach(editor);
  return { doc, text, model, editor, binding };
}

export function connect(a: Y.Doc, b: Y.Doc): void {
  a.on("update", (u: Uint8Array, origin: unknown) => origin !== "net" && Y.applyUpdate(b, u, "net"));
  b.on("update", (u: Uint8Array, origin: unknown) => origin !== "net" && Y.applyUpdate(a, u, "net"));
}

export function startState(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText("main").insert(0, text);
  return Y.encodeStateAsUpdate(doc);
}

export function destroyClient(c: Client): void {
  c.binding.dispose();
  c.editor.dispose();
  c.model.dispose();
  c.doc.destroy();
}

/** The element that takes the browser's input, and the object that fires its composition events. */
export function inputOf(editor: monaco.editor.ICodeEditor): { kind: string; target: EventTarget | null } {
  const node = editor.getDomNode();
  const native = node?.querySelector(".native-edit-context") as (HTMLElement & { editContext?: EventTarget }) | null;
  if (native?.editContext) return { kind: "EditContext", target: native.editContext };
  return { kind: "textarea", target: node?.querySelector("textarea.inputarea") ?? null };
}

export { monaco, Y };
