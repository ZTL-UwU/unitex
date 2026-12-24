// node test/edges.ts <chromium|firefox> <editcontext|textarea> <sync|task>
import { open, serve } from "./browser.ts";

const [name = "chromium", mode = "editcontext", release = "task"] = process.argv.slice(2);
const TEXT = "one\ntwo\nAAA|BBB\nfour\nfive";
const { server, url } = await serve();
const ime = await open(name, url);
let failed = 0;
try {
  console.log(ime.version);
  const setup = (policy = "hold", extra = {}, text = TEXT) =>
    ime.run((s3, a) => s3.setup(a[0], a[1], a[2], a[3]), [text, mode === "editcontext", policy, { release, ...extra }]);
  const remote = (...e: [number, number, string]) => ime.run((s3, e) => s3.remote(...(e as [])), e);
  const state = () => ime.run((s3) => s3.state()) as Promise<any>;
  const type = async (...texts: string[]) => { for (const t of texts) { await ime.preedit(t); await ime.settle(); } };
  const tell = (name: string, ok: boolean | null, detail: unknown) => {
    if (ok === false) failed++;
    console.log(`${ok === null ? "info" : ok ? "ok  " : "FAIL"} ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  };
  const types = (s: any, re = /composition|blur|monaco|release/) => s.log.map((l: any) => l.type).filter((t: string) => re.test(t)).join(", ");
  const same = (s: any) => s.a === s.b && s.a === s.shared && !s.holding;

  // Held edits, positions and carets while the composition goes on.
  await setup();
  await type("n", "ni");
  await remote(9, 0, "XY");
  await remote(1, 0, "Z");
  await type("ni h");
  let s = await state();
  tell("while held", s.holding && s.a === "one\ntwo\nAAAni hBBB\nfour\nfive" && s.b === "oZne\ntwo\nAXYAAni hBBB\nfour\nfive" && s.b === s.shared, [s.a, s.b]);
  const carets = await ime.run((s3) => {
    const at = s3.a.model.getOffsetAt(s3.a.editor.getPosition());
    const shared = s3.a.binding.pending.toShared(at);
    return { before: s3.b.model.getValue().slice(0, shared), back: s3.a.binding.pending.toEditor(shared) === at };
  });
  tell("caret positions map while held", carets.before.endsWith("ni h") && carets.back, carets);
  await ime.commit("你好"); await ime.settle();
  s = await state();
  tell("after commit", same(s) && s.a === "oZne\ntwo\nAXYAA你好BBB\nfour\nfive", [s.a]);

  // Focus moves away.
  await setup();
  await type("n", "ni");
  await remote(9, 0, "X");
  await ime.run(() => document.getElementById("elsewhere")!.focus());
  await ime.settle();
  s = await state();
  tell("focus lost", same(s), [s.a, types(s)]);

  const page = ime.page;
  if (page) {
  // The window loses focus or the tab is hidden: a second tab in front, without focus emulation.
  await setup();
  await type("n", "ni");
  await remote(9, 0, "X");
  await page.evaluate(() => {
    (window as any).seen = [];
    document.addEventListener("visibilitychange", () => (window as any).seen.push(document.visibilityState));
    window.addEventListener("blur", () => (window as any).seen.push("window blur"));
  });
  // Playwright pretends that every page has focus. Turn that off here.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  const other = await page.context().newPage();
  await other.bringToFront();
  await new Promise((r) => setTimeout(r, 300));
  s = await state();
  tell("tab behind another tab", null, [s.a, "holding " + s.holding, await page.evaluate(() => [document.visibilityState, document.hasFocus(), ...(window as any).seen]), types(s)]);
  await other.close();
  await page.bringToFront();
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  // Editor disposed, model switched, binding disposed.
  for (const [what, act] of [
    ["editor disposed", (s3: any) => s3.a.editor.dispose()],
    ["model switched", (s3: any) => s3.a.editor.setModel(s3.monaco.editor.createModel("other", "plaintext"))],
    ["binding disposed", (s3: any) => s3.a.binding.dispose()],
  ] as const) {
    await setup();
    await type("n", "ni");
    await remote(9, 0, "X");
    await ime.run(act);
    await ime.settle();
    const r = await ime.run((s3) => ({
      a: s3.a.model.getValue(), b: s3.b.model.getValue(), shared: s3.a.text.toString(),
      holding: s3.a.binding.holding, inComposition: s3.a.editor.inComposition, log: s3.a.model.isDisposed() ? [] : [],
    }));
    tell(what, r.a === r.b && r.a === r.shared && !r.holding, { text: r.a, "editor.inComposition afterwards": r.inComposition });
    if (what === "model switched") {
      await ime.cancel();
      await ime.settle();
      tell("  the other model stays clean", (await ime.run((s3) => s3.a.editor.getModel().getValue())) === "other",
        await ime.run((s3) => [s3.a.editor.getModel().getValue(), "inComposition " + s3.a.editor.inComposition]));
    }
  }
  // model disposed: nothing to show, but it must not throw.
  await setup();
  await type("n");
  await remote(9, 0, "X");
  tell("model disposed", null, await ime.run((s3) => { try { s3.a.editor.setModel(null); s3.a.model.dispose(); return "no error"; } catch (e) { return String(e); } }));

  // A long composition: edits on other lines go in after maxHold, the others wait.
  await setup("hold", { maxHold: 150 });
  await type("n", "ni");
  await remote(1, 0, "Z");
  await remote(10, 0, "X");
  await new Promise((r) => setTimeout(r, 400));
  s = await state();
  tell("long composition, partial release", s.a === "oZne\ntwo\nAAAniBBB\nfour\nfive" && s.holding, [s.a, s.b]);
  await type("ni h", "ni hao");
  await ime.commit("你好"); await ime.settle();
  s = await state();
  tell("long composition, end", same(s) && s.a === "oZne\ntwo\nAXAA你好BBB\nfour\nfive", [s.a]);

  // Undo and redo afterwards; undo in the middle.
  const undoRedo = await ime.run((s3) => { const m = s3.a.model; const r = []; m.undo(); r.push(m.getValue(), m.canUndo()); m.redo(); r.push(m.getValue(), s3.b.model.getValue()); return r; });
  tell("undo, redo", undoRedo[0] === "oZne\ntwo\nAXAABBB\nfour\nfive" && undoRedo[1] === false && undoRedo[2] === s.a && undoRedo[3] === s.a, undoRedo);
  await setup();
  await type("n", "ni");
  await remote(9, 0, "X");
  await ime.run((s3) => s3.a.model.undo());
  await ime.settle();
  s = await state();
  const midUndo = s.a;
  await type("ni h");
  await ime.commit("你好"); await ime.settle();
  s = await state();
  tell("undo called during a composition does nothing", midUndo.includes("AAAni") && same(s) && s.a === "one\ntwo\nAXAA你好BBB\nfour\nfive", [midUndo, s.a]);

  // Several carets, and a composition that replaces a selection.
  await setup();
  await ime.run((s3) => s3.a.editor.setSelections([new s3.monaco.Selection(3, 4, 3, 4), new s3.monaco.Selection(4, 3, 4, 3)]));
  await ime.settle();
  await type("n", "ni");
  await remote(9, 0, "X");
  await type("ni h");
  await ime.commit("你好"); await ime.settle();
  s = await state();
  tell("two carets", same(s) && s.a === "one\ntwo\nAXAA你好BBB\nfo你好ur\nfive", [s.a]);
  await setup();
  await ime.run((s3) => s3.a.editor.setSelection(new s3.monaco.Selection(3, 2, 3, 6)));
  await ime.settle();
  await type("n", "ni");
  await remote(9, 0, "X");
  await remote(1, 0, "Z");
  await type("ni h");
  await ime.commit("你好"); await ime.settle();
  s = await state();
  tell("composing over a selection", same(s) && ["oZne\ntwo\nAX你好B\nfour\nfive", "oZne\ntwo\nA你好XB\nfour\nfive"].includes(s.a), [s.a]);

  // Key events during a composition: can they reveal a composition that has already ended?
  if (page) {
  await setup();
  await type("n");
  await page.keyboard.press("Shift");
  await ime.commit("你"); await ime.settle();
  await page.keyboard.press("Shift");
  s = await state();
  tell("keydown [key, keyCode, isComposing] during and after", null, s.log.filter((l: any) => l.type === "keydown").map((l: any) => l.detail));
  }

  // Words typed back to back with no pause, with an edit on the same line held for each one.
  const words: [string, string][] = [["ㅎ", "하"], ["ㄱ", "그"], ["n", "你"], ["h", "好"]];
  for (const pause of [false, true]) {
    let wrong = 0;
    let first = "";
    let longest = 0;
    for (let round = 0; round < 15; round++) {
      await setup();
      let want = "";
      const sent: Promise<unknown>[] = [];
      for (const [p, c] of words) {
        sent.push(ime.preedit(p), remote(9, 0, "."), ime.preedit(p + "x"), ime.commit(c));
        if (pause) await ime.settle();
        want += c;
      }
      await Promise.all(sent);
      await ime.settle();
      s = await state();
      const ok = same(s) && s.a === `one\ntwo\nA....AA${want}BBB\nfour\nfive`;
      if (!ok) { wrong++; first ||= s.a; }
      const held = s.log.filter((l: any) => l.type === "release").length;
      longest = Math.max(longest, held ? 0 : 1);
    }
    tell(`4 words back to back, ${pause ? "a frame between words" : "no pause"}, 15 rounds`, wrong === 0, wrong ? `${wrong} wrong, such as ${JSON.stringify(first)}` : "all right");
  }

  // Ordinary typing right after a remote edit on the same line, before the next frame.
  let bad = "";
  for (let round = 0; round < 15; round++) {
    await setup();
    await Promise.all([remote(9, 0, "X"), ime.commit("a"), remote(9, 0, "Y"), ime.commit("b")]);
    await ime.settle();
    s = await state();
    if (!same(s) || s.a !== "one\ntwo\nAYXAAabBBB\nfour\nfive") bad ||= s.a;
  }
  tell("plain typing between remote edits, no pause, 15 rounds", !bad, bad || "all right");
} finally {
  await ime.close();
  await server.close();
}
console.log(`${name} ${mode} ${release}: ${failed} failed`);
