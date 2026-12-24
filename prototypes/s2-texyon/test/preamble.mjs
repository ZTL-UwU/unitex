// What a preamble edit does to the edits after it. node test/preamble.mjs --doc=fpga
import { args, DOCS, load, start } from "../lib.mjs";
const { doc = "fpga", file = "fir.tex", late = "bnn.tex", mode = "raster" } = args();
const s = await start();
s.page.on("console", (message) => console.log(message.text()));
console.log(doc, "load", load().join(" "));
await s.page.evaluate(([doc, options]) => s2.open(doc, options), [doc, { ...DOCS[doc], mode }]);
await s.page.evaluate(async ([file, late]) => {
  const out = { push: (line) => console.log(line) };
  const step = async (label, path, at, remove, insert) => {
    const r = await session.edit(path, at, at + remove, insert, {});
    out.push(`${label.padEnd(34)} total ${Math.round(r.total)} ms, shipped ${r.shipouts}, from rung ${r.rung} of ${r.rungs}, ladder ${r.ladder} MB, tail ${r.tail}, view ${session.viewer.visible()}, errors ${r.errors}`);
  };
  const go = async (path) => {
    const text = session.files.get(path);
    let at = text.indexOf(". ", Math.floor(text.length / 2)) + 1;
    const located = await session.engine.forwardSearch(path, text.slice(0, at).split("\n").length);
    session.viewer.show(located.rect.pageIndex);
    await s2.sleep(200);
    return at;
  };
  const typing = async (label, path, settle) => {
    const at = await go(path);
    for (let i = 0; i < 4; i++) await step(`${label} key ${i + 1}`, path, at, 0, "x");
    if (settle) { const t = performance.now(); await session.settleTail(); out.push(`  tail took ${Math.round(performance.now() - t)} ms, rungs ${session.last.stats.checkpointRungs}`); }
  };
  await typing("fresh, early", file, true);
  await typing("settled, late", late, true);
  await typing("settled, early", file, true);
  const main = session.files.get("main.tex");
  const at = main.indexOf("\\begin{document}");
  await step("preamble add", "main.tex", at, 0, "\\newcommand{\\stwo}{two}\n");
  { const t = performance.now(); await session.settleTail(); out.push(`  tail took ${Math.round(performance.now() - t)} ms`); }
  await typing("after preamble, early", file, true);
  await typing("after preamble, late", late, true);
  await typing("again early", file, true);

}, [file, late]);

await s.close();
