import { connect, createClient, destroyClient, inputOf, monaco, startState, type Client } from "./clients.ts";
import type { Policy } from "./binding.ts";

const MARK = "◆";
const START = "First line, leave it alone.\nSecond line, leave it alone.\nType here: | and not after this.\nLast line.";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const policy = $<HTMLSelectElement>("policy");
const input = $<HTMLSelectElement>("input");
const auto = $<HTMLInputElement>("auto");
const logBox = $<HTMLTextAreaElement>("log");
const verdicts = $("verdicts");

let a: Client | undefined;
let b: Client | undefined;
let lines: string[] = [];
let began = 0;
let round = "";
let timer: ReturnType<typeof setTimeout> | undefined;
/** Goes on from word to word, so that short words also meet every kind of edit. */
let step = 0;
let hits = 0;
/** Judges the last word. Runs before the next key changes the text. */
let judge: (() => void) | undefined;
let word: { text: string; from: number; to: number } | undefined;

const plain = (text: string) => text.replaceAll(MARK, "");
function log(type: string, detail?: unknown): void {
  lines.push(`${String(Math.round(performance.now() - began)).padStart(6)} ${type}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  logBox.value = lines.join("\n");
  logBox.scrollTop = logBox.scrollHeight;
}
function verdict(text: string, bad = false): void {
  const row = document.createElement("div");
  row.textContent = `${round}: ${text}`;
  if (bad) row.className = "bad";
  verdicts.append(row);
  log(bad ? "RESULT bad" : "RESULT ok", text);
}

/** Where the word being composed starts and ends in the other editor. */
function composedRange(): [number, number] {
  const at = a!.model.getOffsetAt(a!.editor.getPosition()!);
  const before = plain(a!.model.getValue().slice(0, at)).length;
  const from = word!.from;
  return [toMarked(from), toMarked(Math.max(before, from))];
}
/** Offset without marks to offset in the other editor's text. */
function toMarked(offset: number): number {
  const text = b!.model.getValue();
  let seen = 0;
  for (let i = 0; i < text.length; i++) {
    if (seen === offset) return i;
    if (text[i] !== MARK) seen++;
  }
  return text.length;
}
function sendRemote(step: number): void {
  if (!b || !word) return;
  const [from, to] = composedRange();
  const text = b.model.getValue();
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const places: [string, number][] = [
    ["before, same line", lineStart + 4],
    ["inside", from + Math.ceil((to - from) / 2)],
    ["after", to + 4],
    ["line above", 5],
  ];
  const [where, offset] = places[step % places.length]!;
  const p = b.model.getPositionAt(offset);
  log("remote edit", where);
  b.editor.executeEdits("remote", [{ range: new monaco.Range(p.lineNumber, p.column, p.lineNumber, p.column), text: MARK }]);
}

const around = (text: string, at: number) => text.slice(Math.max(0, at - 15), at + 25);

function start(): void {
  clearTimeout(timer);
  judge = undefined;
  step = hits = 0;
  word = undefined;
  if (a) destroyClient(a);
  if (b) destroyClient(b);
  $("a").replaceChildren();
  $("b").replaceChildren();
  const state = startState(START.replace("|", ""));
  const editContext = input.value === "editcontext";
  const options = { release: "task", maxHold: 2000, groupUndo: true } as const;
  a = createClient($("a"), state, editContext, { ...options, policy: policy.value as Policy, log });
  b = createClient($("b"), state, editContext, { ...options, policy: "hold" });
  connect(a.doc, b.doc);
  const { kind, target } = inputOf(a.editor);
  $("actual").textContent = `In use: ${kind}`;
  log("start", { round, policy: policy.value, asked: input.value, inUse: kind });
  for (const type of ["compositionstart", "compositionupdate", "compositionend", "textupdate"])
    target?.addEventListener(type, (e) => {
      const event = e as CompositionEvent & { text?: string };
      const data = event.data ?? event.text ?? "";
      log(`dom ${type}`, data);
      if (type === "compositionend") committed = data;
    }, true);
  let committed: string | undefined;
  const { editor, model } = a;
  editor.onKeyDown(({ browserEvent: e }) => {
    log("keydown", [e.key, e.keyCode, e.isComposing]);
    if (!word) judge?.();
  });
  editor.onDidBlurEditorText(() => log("blur"));
  editor.onDidCompositionStart(() => {
    log("monaco start");
    judge?.();
    committed = undefined;
    const s = editor.getSelection()!;
    const offset = (p: monaco.IPosition) => plain(model.getValue().slice(0, model.getOffsetAt(p))).length;
    word = { text: plain(model.getValue()), from: offset(s.getStartPosition()), to: offset(s.getEndPosition()) };
    clearTimeout(timer);
    const send = () => {
      sendRemote(step++);
      hits++;
      timer = setTimeout(send, 500);
    };
    if (auto.checked) timer = setTimeout(send, 120);
  });
  editor.onDidCompositionEnd(() => {
    log("monaco end");
    clearTimeout(timer);
    const done = word;
    word = undefined;
    // The browser's own event may come just after Monaco's, and held edits go in after that.
    const check = () => {
      if (judge !== check) return;
      judge = undefined;
      if (!done || a?.model !== model) return;
      const text = model.getValue();
      const want = done.text.slice(0, done.from) + (committed ?? "") + done.text.slice(done.to);
      const caret = editor.hasTextFocus() ? plain(text.slice(0, model.getOffsetAt(editor.getPosition()!))).length : undefined;
      // Edits still held are missing on the left for good reason.
      const same = !a.binding.pending.empty || text === b!.model.getValue();
      if (plain(text) !== want) verdict(`TEXT DAMAGED for ${JSON.stringify(committed)}. Wanted ${JSON.stringify(around(want, done.from))}, got ${JSON.stringify(around(plain(text), done.from))}`, true);
      else if (!same) verdict("the two editors differ", true);
      else if (caret !== undefined && caret !== done.from + (committed ?? "").length) verdict(`caret in the wrong place after ${JSON.stringify(committed)}`, true);
      else verdict(committed ? `${committed} is fine` : "cancelled word is fine");
    };
    judge = check;
    setTimeout(check, 100);
  });
  editor.setPosition(model.getPositionAt(START.indexOf("|")));
  editor.focus();
}

setInterval(() => {
  const count = a ? a.binding.pending.delta.ops.filter((op) => op.insert || op.delete).length : 0;
  $("holding").textContent = `Held edits: ${count}`;
}, 100);

const rounds = [["hold", "editcontext"], ["hold", "textarea"], ["immediate", "editcontext"], ["immediate", "textarea"]];
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-round]"))
  button.addEventListener("click", () => {
    const n = Number(button.dataset.round);
    [policy.value, input.value] = rounds[n - 1] as [string, string];
    round = `Round ${n}`;
    document.querySelectorAll("[data-round]").forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
    start();
  });
for (const select of [policy, input]) select.addEventListener("change", () => { round = "Own choice"; start(); });
$("copy").addEventListener("click", async () => {
  const report = `${navigator.userAgent}\nRemote edits during words in the last round: ${hits}\n\n${verdicts.innerText}\n\n${lines.join("\n")}`;
  try {
    await navigator.clipboard.writeText(report);
    $("copy").textContent = "Copied";
  } catch {
    logBox.value = report;
    logBox.select();
    $("copy").textContent = "Press Ctrl+C";
  }
  setTimeout(() => ($("copy").textContent = "Copy report"), 2000);
});

if (typeof (globalThis as { EditContext?: unknown }).EditContext !== "function") {
  $("actual").textContent = "This browser has no EditContext. Do rounds 2 and 4 only.";
  for (const n of [1, 3]) document.querySelector<HTMLButtonElement>(`[data-round="${n}"]`)!.disabled = true;
  input.querySelector<HTMLOptionElement>("[value=editcontext]")!.disabled = true;
  input.value = "textarea";
}
began = performance.now();
