// First build. node test/first.mjs --doc=howell --mode=svg
import { args, DOCS, load, MB, start } from "../lib.mjs";
const { doc = "howell", mode = "svg", browser, throttle = "1", again } = args();
const s = await start({ browser, throttle: Number(throttle) });
const before = load();
const options = { ...DOCS[doc], mode };
const r = await s.page.evaluate(([doc, options]) => s2.open(doc, options), [doc, options]);
const memory = await s.memory();
const { diagnostics, log, stats, phases, ...rest } = r;
console.log(JSON.stringify({ doc, mode, browser: s.version, load: before, ...rest, stats, phases, wasmMB: MB(memory.wasm), jsMB: MB(memory.js), pssMB: MB(memory.pss), bundle: { requests: s.server.stats.requests, bytes: s.server.stats.bytes, upstream: s.server.stats.upstream } }));
console.log(diagnostics.filter((d) => d.severity === "error").slice(0, 10), diagnostics.length, log.filter((l) => l.level === "error").slice(0, 5), s.problems);
if (again) {
  const t = await s.page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      const r = await session.engine.compile(session.input());
      const changed = session.viewer.apply(r).changed;
      out.push({ ms: performance.now() - t, stats: r.stats, changed, pages: r.preview.pages.length, undefinedRefs: r.preview.diagnostics.filter((d) => /undefined|Rerun|may have changed/i.test(d.message)).length });
    }
    return out;
  });
  console.log(JSON.stringify(t));
}
await s.page.screenshot({ path: `${process.env.S2_SHOT ?? "/tmp"}/s2-${doc}-${mode}.png` });
await s.close();
