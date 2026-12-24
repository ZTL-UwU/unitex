// 500 edits. node test/edits.mjs --doc=howell --mode=raster --run=1
import { args, DOCS, load, MB, quantile, save, start } from "../lib.mjs";
const { doc = "howell", mode = "raster", browser, throttle = "1", run = "1", dpr = "1", live, tailDelay = "300", plan, tag = "", interval = "120", svgAs, settle, stations = "3", warm } = args();
const SITES = {
  howell: { early: ["ch_background.tex"], middle: ["ch_optimization_dynamics.tex", "ch_calipso.tex"], late: ["ch_contact_implicit_control.tex", "ch_predictive_sampling.tex"] },
  fpga: { early: ["intro.tex", "fir.tex"], middle: ["fft.tex", "sparse_matrix_vector.tex"], late: ["sorting.tex", "huffman_encoding.tex", "bnn.tex"] },
  get fpga2() { return this.fpga; },
  hott: { early: ["preliminaries.tex"], middle: ["induction.tex", "hits.tex"], late: ["categories.tex", "setmath.tex", "reals.tex"] },
};
const s = await start({ browser, throttle: Number(throttle), dpr: Number(dpr) });
const loads = [load()];
const options = { ...DOCS[doc], mode, live: Boolean(live), tailDelay: Number(tailDelay), svgAs };
const first = await s.page.evaluate(([doc, options]) => s2.open(doc, options), [doc, options]);
const memory = [{ edits: 0, ...(await s.memory()) }];
await s.page.evaluate(() => session.settleTail());
let running = true;
const poll = (async () => {
  while (running) {
    await new Promise((resolve) => setTimeout(resolve, 8000));
    if (!running) break;
    const edits = await s.page.evaluate(() => session.records.length).catch(() => null);
    memory.push({ edits, ...(await s.memory().catch(() => ({}))) });
    loads.push(load());
  }
})();
const preamble = doc === "hott" ? "main.tex" : "main.tex";
const cap = Number(args().cap ?? 0);
const partial = cap && new Promise((resolve) => setTimeout(resolve, cap * 1000)).then(() => s.page.evaluate(() => ({ ms: 0, records: session.records, tails: session.tails, settles: [], state: [session.running, session.waiting.length, session.tailPending] })));
const whole = s.page.evaluate((input) => s2.bench(input), { sites: SITES[doc], preamble, seed: 7 + Number(run), plan: plan ? JSON.parse(plan) : undefined, interval: Number(interval), settle: settle !== "false", stations: Number(stations), warm: Boolean(warm) }).catch((error) => ({ crashed: String(error), records: [], tails: [] }));
const result = await (cap ? Promise.race([whole, partial]) : whole);
if (cap) console.log(result.state, result.records.map((r) => `${Math.round(r.at / 100) / 10} ${r.kind} ${r.where} p${r.page} total ${Math.round(r.total)} wait ${Math.round(r.wait)} engine ${Math.round(r.engine)} ship ${r.shipouts} rung ${r.rung} ${r.blockedBy} b${r.batch}`).join("\n"));
running = false;
memory.push({ edits: result.records.length, ...(await s.memory().catch(() => ({}))) });
await s.close();

const row = (name, records) => {
  const ok = records.filter((r) => r.total !== undefined);
  if (ok.length === 0) return;
  const t = ok.map((r) => r.total);
  const f = (v) => String(Math.round(v)).padStart(6);
  console.log(`${name.padEnd(22)} n=${String(ok.length).padStart(3)} median ${f(quantile(t, 0.5))} p95 ${f(quantile(t, 0.95))} worst ${f(Math.max(...t))} | <100ms ${Math.round((ok.filter((r) => r.total < 100).length / ok.length) * 100)}% | wait ${f(quantile(ok.map((r) => r.wait), 0.5))} engine ${f(quantile(ok.map((r) => r.engine), 0.5))} tex ${f(quantile(ok.map((r) => r.tex), 0.5))} render ${f(quantile(ok.map((r) => r.render), 0.5))} paint ${f(quantile(ok.map((r) => r.paint + r.apply), 0.5))} visible ${ok.filter((r) => r.changedVisible > 0).length}`);
};
const { records, tails, settles = [] } = result;
console.log(`## ${doc} ${mode} run ${run} ${tag} throttle ${throttle} dpr ${dpr} live ${Boolean(live)} tailDelay ${tailDelay} ${s.version}; load ${loads.map((l) => l[0]).join(" ")}`);
console.log(`first ${Math.round(first.firstReply)} ms, ${first.pages} pages; bench ${Math.round(result.ms / 1000)} s; crashed ${result.crashed ?? result.dead}; missed ${result.missed}; errors ${records.filter((r) => r.error).length}; aborted ${records.filter((r) => r.aborted).length}; problems ${s.problems.slice(0, 3)} ${result.error ?? ""}`);
if (warm) row("all but the warm-up", records.filter((r) => r.kind !== "warm"));
row("all", records);
for (const kind of [...new Set(records.map((r) => r.kind))].sort()) row(kind, records.filter((r) => r.kind === kind));
for (const where of ["early", "middle", "late"]) row(`@${where}`, records.filter((r) => r.where === where && r.kind !== "preamble"));
row("first at a station", records.filter((r) => r.first));
row("not first, no preamble", records.filter((r) => !r.first && r.kind !== "preamble"));
row("engine was idle", records.filter((r) => !r.blockedBy));
row("during a tail chunk", records.filter((r) => r.blockedBy === "tail"));
if (tails.length) console.log(`tail chunks ${tails.length}: median ${Math.round(quantile(tails.map((t) => t.ms), 0.5))} p95 ${Math.round(quantile(tails.map((t) => t.ms), 0.95))} worst ${Math.round(Math.max(...tails.map((t) => t.ms)))}`);
if (settles.length) console.log(`rest of the document after a move, s: ${settles.map((ms) => (ms / 1000).toFixed(1)).join(" ")}`);
console.log("memory edits:wasm/js/pss MB", memory.map((m) => `${m.edits}:${MB(m.wasm)}/${MB(m.js)}/${MB(m.pss)}`).join(" "));
save(`edits-${doc}-${mode}-${browser ?? "chromium"}${tag ? "-" + tag : ""}-${run}.json`, { doc, mode, browser: s.version, throttle, dpr, live: Boolean(live), tailDelay, loads, first: { ...first, diagnostics: first.diagnostics.length, log: undefined }, memory, records, tails, settles, crashed: result.crashed ?? result.dead });
