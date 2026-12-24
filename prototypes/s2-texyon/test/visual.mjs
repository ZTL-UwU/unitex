// Pictures of live pages, next to the same pages of a PDF built by the local XeLaTeX.
// node test/visual.mjs --doc=fpga2 --pages=1,30,120 --mode=raster [--export]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, DOCS, here, load, start } from "../lib.mjs";
const { doc = "fpga2", pages = "1,30,120", mode = "raster", native, export: exporting } = args();
const out = join(here, ".work/visual");
mkdirSync(out, { recursive: true });
const s = await start();
await s.page.evaluate(([doc, options]) => s2.open(doc, options), [doc, { ...DOCS[doc], mode, scale: 1.25 }]);
await s.page.evaluate(async (main) => {
  // Reads the .aux of the first build, so that references are there.
  const files = session.input();
  let r = await session.engine.compile({ ...files, [main]: files[main].replace(/^\\begin\{document\}/m, "%\n\\begin{document}") }, undefined, session.options.mode === "raster" ? 1.25 : undefined);
  while (r.tailPending) r = await session.engine.continueTail();
  session.last = r;
  session.viewer.apply(r);
}, DOCS[doc].main);
console.log(`## ${doc} ${mode} load ${load().join(" ")}; ${await s.page.evaluate(() => { const p = session.last.preview; return `${p.pages.length} pages, approximated ${session.last.stats?.unsupportedPages ?? p.unsupportedPages}`; })}`);
for (const number of pages.split(",").map(Number)) {
  await s.page.evaluate(async (index) => { session.viewer.show(index); await session.viewer.settled(); }, number - 1);
  const slot = await s.page.evaluateHandle((index) => session.viewer.slots[index], number - 1);
  await slot.asElement().screenshot({ path: join(out, `${doc}-${mode}-${number}-live.png`) });
  if (native) execFileSync("pdftoppm", ["-r", "90", "-png", "-f", String(number), "-l", String(number), "-singlefile", native, join(out, `${doc}-${mode}-${number}-native`)]);
}
if (exporting) {
  const pdf = await s.page.evaluate(async () => {
    const t = performance.now();
    const e = await session.engine.exportPdf();
    let binary = ""; for (let i = 0; i < e.pdf.length; i += 32768) binary += String.fromCharCode(...e.pdf.subarray(i, i + 32768));
    return { bytes: btoa(binary), passes: e.passes, pages: e.result.preview.pages.length, ms: performance.now() - t };
  }).catch((error) => ({ error: String(error).split("\n")[0] }));
  console.log(`export: ${pdf.error ?? `${pdf.pages} pages, ${pdf.passes} passes, ${Math.round(pdf.ms)} ms`}`);
  if (pdf.bytes) writeFileSync(join(here, ".work", `${doc}-visual.pdf`), Buffer.from(pdf.bytes, "base64"));
}
await s.close();
