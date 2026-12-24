// Every LaTeX sample: outcome, pages and diagnostics against samples/manifest.json.
import { readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { args, here, load, save, start } from "../lib.mjs";
const { bbl } = args();
const manifest = JSON.parse(readFileSync(join(here, "../../samples/manifest.json"), "utf8"));
const samples = (manifest.samples ?? manifest).filter((sample) => sample.requirement.language === "latex");
const s = await start();
console.log("load", load().join(" "));
const out = [];
for (const sample of samples) {
  const result = await s.page.evaluate(async ([folder, main]) => {
    const started = performance.now();
    const r = await s2.open(`sample:${folder}`, { main, mode: "svg" });
    const { engine } = session;
    let exported = null;
    try {
      const { pdf, passes, result, unsettled } = await engine.exportPdf();
      exported = { bytes: Array.from(pdf), passes, unsettled, pages: result.preview.pages.length, diagnostics: result.preview.diagnostics };
    } catch (error) { exported = { error: String(error) }; }
    await engine.close();
    return { outcome: r.outcome, aborted: r.aborted, provisional: r.provisional, pages: r.pages, diagnostics: r.diagnostics, exported, ms: performance.now() - started, first: r.firstReply, errors: r.log.filter((l) => l.level === "error").map((l) => l.message.split("\n")[0]) };
  }, [sample.folder, sample.requirement.main]).catch((error) => ({ crashed: String(error) }));
  const show = (d) => `${d.severity} ${d.path}:${d.line} ${d.message.split("\n")[0].slice(0, 110)}`;
  if (result.exported?.bytes) {
    mkdirSync(join(here, ".work/samples"), { recursive: true });
    writeFileSync(join(here, ".work/samples", `${sample.id}.pdf`), Buffer.from(result.exported.bytes));
    delete result.exported.bytes;
  }
  const found = result.exported?.diagnostics ?? result.diagnostics ?? [];
  const wanted = sample.diagnostics.map((w) => ({ ...w, hit: found.find((d) => d.severity === w.severity && d.path === w.path && d.line === w.line && d.message.includes(w.message)) ? "exact" : found.find((d) => d.message.includes(w.message)) ? "message only" : "no" }));
  console.log(`\n${sample.id} [${sample.requirement.engine}] expect ${sample.expect} ${sample.pages ?? "-"}p -> ${result.crashed ?? `${result.outcome}${result.aborted ? " aborted: " + result.aborted : ""} ${result.pages}p, first ${Math.round(result.first)} ms; export ${result.exported.error ?? `${result.exported.pages}p in ${result.exported.passes} passes`}`}`);
  for (const w of wanted) console.log(`  manifest ${w.severity} ${w.path}:${w.line} ${w.message} -> ${w.hit}`);
  for (const d of found.filter((d) => d.severity !== "info").slice(0, 4)) console.log(`  texyon ${show(d)}`);
  out.push({ id: sample.id, ...result, wanted });
}
save("samples.json", out);
await s.close();
