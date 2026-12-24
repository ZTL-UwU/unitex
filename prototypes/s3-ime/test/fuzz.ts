// Checks the position arithmetic without a browser: random remote edits, holds, releases and local edits.
import * as Y from "yjs";
import Delta from "quill-delta";
import { Pending, type Edit } from "../src/pending.ts";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RUNS = Number(process.argv[2] ?? 20000);
let localEdits = 0;
let partial = 0;
for (let seed = 1; seed <= RUNS; seed++) {
  const random = rng(seed);
  const int = (n: number) => Math.floor(random() * n);
  const a = new Y.Doc();
  const b = new Y.Doc();
  const queues: Record<"a" | "b", Uint8Array[]> = { a: [], b: [] };
  a.on("update", (u, origin) => origin !== "net" && queues.b.push(u));
  b.on("update", (u, origin) => origin !== "net" && queues.a.push(u));
  const ta = a.getText("t");
  const tb = b.getText("t");
  let model = "";
  const pending = new Pending();
  const apply = (edits: Edit[]) => {
    for (const e of [...edits].reverse())
      model = model.slice(0, e.offset) + e.text + model.slice(e.offset + e.length);
  };
  ta.observe((event, tr) => {
    if (tr.origin !== "local") pending.addRemote(new Delta(event.delta as never));
  });
  const fail = (why: string) => {
    throw new Error(`seed ${seed}: ${why}\nmodel  ${model}\nshared ${ta}\nother  ${tb}`);
  };
  const check = () => {
    let next = model;
    const edits = new Pending();
    edits.delta = pending.delta;
    for (const e of edits.take().reverse())
      next = next.slice(0, e.offset) + e.text + next.slice(e.offset + e.length);
    if (next !== ta.toString()) fail("editor text plus held edits is not the shared text");
  };
  const pick = (text: string, letters: string) => {
    const offset = int(text.length + 1);
    const length = random() < 0.5 ? 0 : int(Math.min(6, text.length - offset + 1));
    const insert = random() < 0.25 ? "" : Array.from({ length: 1 + int(4) }, () => letters[int(letters.length)]).join("");
    return { offset, length, text: insert };
  };
  for (let step = 0; step < 40; step++) {
    const r = random();
    if (r < 0.35) {
      // A local event with one or two changes, each against the text after the previous one.
      const before = model;
      a.transact(() => {
        for (let i = 0; i < 1 + int(2); i++) {
          const c = pick(model, "abc\n");
          model = model.slice(0, c.offset) + c.text + model.slice(c.offset + c.length);
          for (const e of pending.addLocal(c)) {
            if (e.length) ta.delete(e.offset, e.length);
            if (e.text) ta.insert(e.offset, e.text);
          }
          localEdits++;
        }
      }, "local");
      if (before === undefined) fail("unreachable");
    } else if (r < 0.65) {
      const c = pick(tb.toString(), "XYZ\n");
      b.transact(() => {
        tb.delete(c.offset, c.length);
        tb.insert(c.offset, c.text);
      });
    } else if (r < 0.8 && queues.a.length) Y.applyUpdate(a, queues.a.shift()!, "net");
    else if (r < 0.9 && queues.b.length) Y.applyUpdate(b, queues.b.shift()!, "net");
    else if (r < 0.95) apply(pending.take());
    else {
      const from = int(model.length + 1);
      const to = from + int(model.length - from + 1);
      const inside = model.slice(from, to);
      const edits = pending.takeOutside(from, to);
      if (edits.length && !pending.empty) partial++;
      apply(edits);
      if (!model.includes(inside)) fail("a partial release touched the protected range");
    }
    check();
  }
  for (const u of queues.a) Y.applyUpdate(a, u, "net");
  for (const u of queues.b) Y.applyUpdate(b, u, "net");
  apply(pending.take());
  if (model !== ta.toString() || model !== tb.toString()) fail("clients did not converge");
}
console.log(`${RUNS} sequences passed, ${localEdits} local edits, ${partial} partial releases that kept something held`);
