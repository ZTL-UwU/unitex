// node test/run-matrix.ts <chromium|firefox> <editcontext|textarea> <policy> [sync|task]
import { mkdirSync, writeFileSync } from "node:fs";
import { open, serve } from "./browser.ts";
import { cases, scenarios, START, type Scenario } from "./cases.ts";

const [name = "chromium", mode = "editcontext", policy = "immediate", release = "task"] = process.argv.slice(2);
const verbose = process.env.CASE;

type State = { a: string; b: string; shared: string; caret: number; log: { type: string; detail?: any }[] };
type Row = {
  scenario: string; case: string; text: string; converged: boolean; caret: boolean;
  survived: boolean; undoSteps: number | null; undoText: string; result: string;
};
const { server, url } = await serve();
const ime = await open(name, url);
const rows: Row[] = [];
try {
  if (verbose) console.log(ime.version);

  const begin = () => ime.run((s3, a) => s3.setup(a[0], a[1], a[2], { release: a[3], groupUndo: a[4] }), [START, mode === "editcontext", policy, release, !process.env.SPLIT_UNDO]);
  const commit = async (s: Scenario) => {
    await ime.run((s3) => s3.note("COMMIT"));
    if (s.commit) await ime.commit(s.commit);
    else await ime.cancel();
    await ime.settle();
  };
  const judge = async (s: Scenario, caseName: string, want: string[] | ((t: string) => string)): Promise<Row> => {
    const st = (await ime.run((s3) => s3.state())) as State;
    const upTo = st.log.findIndex((l) => l.type === "COMMIT");
    const early = st.log.slice(0, upTo);
    let text: string;
    if (Array.isArray(want)) text = st.a === want[0] ? "ok" : want.includes(st.a) ? "ok (other side)" : "WRONG";
    else text = want(st.a);
    const caret = s.commit ? st.a.slice(0, st.caret).endsWith(s.commit) && !(s.commit.length > st.caret) : st.a.slice(0, st.caret).replaceAll(".", "").match(/A$|AA?X$|^one\n$|AAA\n$|A$/) !== null;
    const survived = early.filter((l) => l.type === "monaco start").length === 1 && !early.some((l) => l.type === "monaco end" || l.type === "dom compositionend");
    let undoSteps: number | null = null;
    let undoText = "";
    if (s.commit) {
      const undo = await ime.run((s3) => {
        const texts: string[] = [];
        while (s3.a.model.canUndo() && texts.length < 20) { s3.a.model.undo(); texts.push(s3.a.model.getValue()); }
        return texts;
      });
      undoSteps = undo.length;
      undoText = undo.join(" | ");
    }
    if (verbose) for (const l of st.log) console.log("   ", l.type, JSON.stringify(l.detail));
    return { scenario: s.name, case: caseName, text, converged: st.a === st.b && st.a === st.shared, caret, survived, undoSteps, undoText, result: st.a };
  };

  for (const s of scenarios) {
    if (process.env.SCENARIO && s.name !== process.env.SCENARIO) continue;
    for (const c of cases) {
      if (verbose && verbose !== c.name) continue;
      await begin();
      for (const p of s.before) { await ime.preedit(p); await ime.settle(); }
      const edit = c.edit(s.before.at(-1)!.length);
      if (edit) { await ime.run((s3, e) => s3.remote(...(e as [])), edit); await ime.settle(); }
      for (const p of s.after) { await ime.preedit(...p); await ime.settle(); }
      await commit(s);
      rows.push(await judge(s, c.name, c.want(s.commit)));
    }
    if (verbose && verbose !== "stream") continue;
    // A rapid stream: 40 remote edits, 5 ms apart, at changing places, while the user composes.
    await begin();
    await ime.preedit(s.before[0]!);
    await ime.run((s3) => {
      let i = 0;
      s3.stream = new Promise<void>((done) => {
        const timer = setInterval(() => {
          const t: string = s3.b.model.getValue();
          const third = t.split("\n").slice(0, 2).join("\n").length + 1;
          const end = t.indexOf("\n", third);
          const places = [0, third, third + 2, end - 3, end - 2, end, t.length];
          s3.remote(places[i % places.length], 0, ".");
          if (++i === 40) { clearInterval(timer); done(); }
        }, 5);
      });
    });
    const rest = [...s.before.slice(1).map((p) => [p] as [string]), ...s.after];
    for (const p of rest) { await ime.preedit(...p); await ime.settle(); }
    await commit(s);
    await ime.run((s3) => s3.stream);
    await ime.settle();
    rows.push(await judge(s, "stream of 40 edits", (t) => {
      const dots = t.split(".").length - 1;
      const plain = t.replaceAll(".", "") === START.replace("|", s.commit);
      return dots === 40 && plain && t.includes(s.commit) ? "ok" : "WRONG";
    }));
  }
} finally {
  await ime.close();
  await server.close();
}
const good = (r: Row) => r.text.startsWith("ok") && r.converged && r.caret && r.survived;
for (const r of rows)
  if (!good(r) || verbose || r.text !== "ok")
    console.log(`${r.scenario} / ${r.case}: text ${r.text}, ${r.converged ? "" : "NOT "}converged, caret ${r.caret ? "ok" : "WRONG"}, composition ${r.survived ? "kept" : "BROKEN"}  ${JSON.stringify(r.result)}`);
const undoBad = rows.filter((r) => {
  const c = cases.find((c) => c.name === r.case);
  return c && r.undoSteps !== null && !c.want("").includes(r.undoText.split(" | ").at(-1)!);
});
console.log(`${name} ${mode} ${policy} ${release}: undo leaves the wrong text in ${undoBad.length}`, undoBad.slice(0, 3).map((r) => [r.case, r.undoText]));
console.log(`${name} ${mode} ${policy} ${release}: ${rows.filter(good).length} of ${rows.length} good; undo steps ${JSON.stringify([...new Set(rows.filter((r) => r.undoSteps !== null).map((r) => r.undoSteps))])}`);
if (!verbose && !process.env.SCENARIO) {
  mkdirSync(new URL("../runs/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`../runs/${name}-${mode}-${policy}-${release}.json`, import.meta.url), JSON.stringify(rows, null, 1) + "\n");
}
