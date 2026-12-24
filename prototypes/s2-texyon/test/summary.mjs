// Pooled numbers of the runs in runs/edits-*.json. node test/summary.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { here, quantile } from "../lib.mjs";
const groups = {};
for (const name of readdirSync(join(here, "runs")).sort()) {
  const match = name.match(/^edits-(.+)-\d+\.json$/);
  if (match && !name.includes("smoke")) (groups[match[1]] ??= []).push(JSON.parse(readFileSync(join(here, "runs", name), "utf8")));
}
const q = (records, p) => (records.length ? Math.round(quantile(records.map((r) => r.total), p)) : "-");
const line = (records) => `${String(records.length).padStart(5)} edits, median ${q(records, 0.5)}, p95 ${q(records, 0.95)}, worst ${q(records, 1)}, over 100 ms ${Math.round((records.filter((r) => r.total > 100).length / records.length) * 100)}%, over 300 ms ${((records.filter((r) => r.total > 300).length / records.length) * 100).toFixed(1)}%`;
const mb = (bytes) => (bytes ? Math.round(bytes / 1e6) : "-");
for (const [name, runs] of Object.entries(groups)) {
  const all = runs.flatMap((run) => run.records).filter((r) => r.total !== undefined && r.kind !== "warm");
  console.log(`\n${name}: ${line(all)}; each run ${runs.map(({ records }) => { const ok = records.filter((r) => r.total !== undefined && r.kind !== "warm"); return `${q(ok, 0.5)}/${q(ok, 0.95)}/${q(ok, 1)}`; }).join(" ")}`);
  for (const kind of [...new Set(all.map((r) => r.kind))].sort()) console.log(`  ${kind.padEnd(12)} ${line(all.filter((r) => r.kind === kind))}`);
  for (const where of ["early", "middle", "late"]) console.log(`  ${where.padEnd(12)} ${line(all.filter((r) => r.where === where && r.kind !== "preamble"))}`);
  console.log(`  first        ${line(all.filter((r) => r.first))}`);
  console.log(`  the others   ${line(all.filter((r) => !r.first && r.kind !== "preamble"))}`);
  const warm = runs.flatMap((run) => run.records).filter((r) => r.kind === "warm");
  if (warm.length) console.log(`  warm-up      ${line(warm)}`);
  for (const { memory } of runs) {
    const seen = memory.filter((m) => m.pss);
    const half = seen.filter((m) => m.edits >= seen.at(-1).edits / 2);
    const mean = (list) => mb(list.reduce((sum, m) => sum + m.pss, 0) / list.length);
    if (seen.length) console.log(`  memory MB: start ${mb(seen[0].pss)}, first half ${mean(seen.filter((m) => m.edits > 0 && !half.includes(m)))}, second half ${mean(half)}, highest ${mb(Math.max(...seen.map((m) => m.pss)))}; WASM ${mb(seen[0].wasm)} to ${mb(seen.findLast((m) => m.wasm).wasm)}; JS ${mb(seen.findLast((m) => m.js).js)}`);
  }
}
