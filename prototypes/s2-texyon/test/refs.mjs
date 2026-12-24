// References and the bibliography without exportPdf, and BibTeX as WASM in the loop.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { WASI } from "node:wasi";
import { execFileSync } from "node:child_process";
import { args, DOCS, here, load, start } from "../lib.mjs";
const { doc = "fpga2", parts = "seed,nudge,bibtex" } = args();
const { main } = DOCS[doc];
const docs = join(here, ".work/docs", doc);
const refs = join(here, ".work/ref", doc);
const s = await start();
s.page.on("console", (message) => console.log(message.text()));
console.log(`## ${doc} load`, load().join(" "));
await s.page.evaluate(() => {
  globalThis.count = (r) => { const w = r.preview.diagnostics.filter((d) => /(Reference|Citation).*undefined/i.test(d.message)).length; return `${r.preview.pages.length} pages, ${w} undefined references or citations`; };
  globalThis.settle = async (r) => { while (r.tailPending) r = (await session.engine.continueTail()) ?? { ...r, tailPending: false }; return r; };
});
const has = (part) => parts.split(",").includes(part);
if (has("seed") && existsSync(refs)) {
  const extra = {};
  for (const name of execFileSync("ls", [refs]).toString().split("\n")) if (/\.(aux|toc|out|lof|lot|tdo)$/.test(name)) extra[name] = readFileSync(join(refs, name), "utf8");
  await s.page.evaluate(async ([doc, options, main]) => {
    // Aux files of an earlier build, handed over as project files.
    const r = await s2.open(doc, options);
    console.log(`first build with ${Object.keys(options.extra).length} aux files from another build: ${Math.round(r.firstReply)} ms, ${count(session.last)}`);
    const at = session.files.get(main).indexOf("\\begin{document}");
    const files = { ...session.input() };
    const text = files[main];
    const t = performance.now();
    const again = await settle(await session.engine.compile({ ...files, [main]: text.slice(0, at) + "%\n" + text.slice(at) }, [0, 0]));
    console.log(`after a second pass: ${Math.round(performance.now() - t)} ms, ${count(again)}`);
    await session.engine.close();
  }, [doc, { ...DOCS[doc], mode: "raster", extra }, main]);
}
if (has("nudge")) await s.page.evaluate(async ([doc, options, main]) => {
  await s2.open(doc, options);
  console.log(`first build, no aux files: ${count(session.last)}`);
  const files = { ...session.input() };
  const text = files[main];
  for (let i = 1; i <= 3; i++) {
    const t = performance.now();
    const nudged = i % 2 ? text.replace("\\begin{document}", "%\n\\begin{document}") : text;
    const first = await session.engine.compile({ ...files, [main]: nudged }, [30, 31]);
    const visible = performance.now() - t;
    const all = await settle(first);
    const before = all.preview;
    console.log(`nudge ${i} (a comment before \\begin{document}): page 30 after ${Math.round(visible)} ms, all after ${Math.round(performance.now() - t)} ms, ${count(all)}`);
  }
  await session.engine.close();
}, [doc, { ...DOCS[doc], mode: "raster" }, main]);
if (has("bibtex")) {
  // The aux lines that BibTeX reads reach us through the log, by way of one line in front of the main file.
  const hook = "\\AddToHook{enddocument/afterlastpage}{\\def\\citation#1{\\typeout{S2AUX:citation:#1:}}\\def\\bibstyle#1{\\typeout{S2AUX:bibstyle:#1:}}\\def\\bibdata#1{\\typeout{S2AUX:bibdata:#1:}}}";
  const stem = main.replace(/\.tex$/, "");
  const lines = await s.page.evaluate(async ([doc, options, main, hook, stem]) => {
    const text = await (await fetch(`/doc/${doc}/${main}`)).text();
    await s2.open(doc, { ...options, extra: { [main]: hook + text, [`${stem}.bbl`]: null } });
    console.log(`without a .bbl: ${count(session.last)}`);
    return session.last.preview.log.join("\n").split("S2AUX:").slice(1).map((line) => line.replace(/\n/g, "").split(":").slice(0, 2));
  }, [doc, { ...DOCS[doc], mode: "raster" }, main, hook, stem]);
  const aux = lines.map(([kind, value]) => `\\${kind}{${value}}`).join("\n") + "\n";
  const dir = mkdtempSync(join(here, ".work/bib-"));
  writeFileSync(join(dir, "x.aux"), aux);
  const style = lines.find(([kind]) => kind === "bibstyle")?.[1];
  for (const bib of (lines.find(([kind]) => kind === "bibdata")?.[1] ?? "").split(",")) copyFileSync(join(docs, `${bib}.bib`), join(dir, `${bib}.bib`));
  copyFileSync(existsSync(join(docs, `${style}.bst`)) ? join(docs, `${style}.bst`) : execFileSync("kpsewhich", [`${style}.bst`]).toString().trim(), join(dir, `${style}.bst`));
  const module = await WebAssembly.compile(readFileSync(join(here, ".work/bibtex-wasm.wasm")));
  const wasi = new WASI({ version: "preview1", args: ["bibtex", "x.aux"], preopens: { ".": dir }, returnOnExit: true });
  const t = performance.now();
  const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
  wasi.start(instance);
  const bbl = readFileSync(join(dir, "x.bbl"), "utf8");
  console.log(`${lines.filter(([kind]) => kind === "citation").length} citations from the log, style ${style}; BibTeX ${Math.round(performance.now() - t)} ms; .bbl same as TeX Live's: ${bbl === readFileSync(join(docs, `${stem}.bbl`), "utf8")}`);
  await s.page.evaluate(async ([main, stem, bbl]) => {
    const files = { ...session.input(), [`${stem}.bbl`]: bbl };
    let t = performance.now();
    let r = await settle(await session.engine.compile(files, [0, 0]));
    console.log(`.bbl added: ${Math.round(performance.now() - t)} ms, shipped ${r.stats.shipouts}, ${count(r)}`);
    t = performance.now();
    r = await settle(await session.engine.compile({ ...files, [main]: files[main].replace("\\begin{document}", "%\n\\begin{document}") }, [0, 0]));
    console.log(`one nudge: ${Math.round(performance.now() - t)} ms, ${count(r)}`);
  }, [main, stem, bbl]);
}
console.log(s.problems.join("\n"));
await s.close();
