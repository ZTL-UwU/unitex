// Our interface's assumptions. node test/interface.mjs --doc=hott
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, DOCS, here, load, start } from "../lib.mjs";
const { doc = "fpga2", mode = "svg", early = "intro.tex", late = "sorting.tex", image, parts = "pages,commands,search,live,export,image" } = args();
const s = await start();
s.page.on("console", (message) => console.log(message.text()));
console.log(`## ${doc} ${mode} load`, load().join(" "));
await s.page.evaluate(([doc, options]) => s2.open(doc, options), [doc, { ...DOCS[doc], mode }]);
const has = (part) => parts.split(",").includes(part);
if (has("pages")) await s.page.evaluate(async (file) => {
  const { engine } = session;
  const files = session.input();
  const at = files[file].indexOf(". ", files[file].length / 2 | 0) + 1;
  const text = files[file];
  const located = await engine.forwardSearch(file, text.slice(0, at).split("\n").length);
  const p = located.rect.pageIndex;
  const before = session.last.preview;
  // An edit that adds a page near the start, bounded to the page it is on.
  const input = { ...files, [file]: text.slice(0, at) + "\n\n\\newpage\n\n" + text.slice(at) };
  let r = await engine.compile(input, [p, p]);
  const versions = (preview) => preview.pages.map((page) => page.version);
  console.log(`pages before ${before.pages.length}; page-adding edit on page ${p}, viewport [${p},${p}]: pages ${r.preview.pages.length}, tail ${r.tailPending}, changed ${r.preview.pages.map((page, i) => (page === before.pages[i] ? -1 : i)).filter((i) => i >= 0)}, shipped ${r.stats.shipouts}`);
  let chunks = 0; let last = r; const seen = [];
  while (last.tailPending) { const next = await engine.continueTail(); if (!next) break; chunks++; seen.push(`${next.preview.pages.length}(+${next.preview.pages.filter((page, i) => page !== last.preview.pages[i]).length})`); last = next; }
  console.log(`tail in ${chunks} chunks, page count (changed): ${seen.slice(0, 12).join(" ")} … ${seen.slice(-2).join(" ")}`);
  console.log(`changed in total ${last.preview.pages.filter((page, i) => page !== before.pages[i]).length} of ${last.preview.pages.length}; versions ${Math.min(...versions(last.preview))}..${Math.max(...versions(last.preview))}, unique ${new Set(versions(last.preview)).size}`);
  // Undo it: does a page get its old version back?
  const undone = await engine.compile(files, undefined);
  console.log(`undo: pages ${undone.preview.pages.length}, same svg as at first ${undone.preview.pages.filter((page, i) => page.svg === before.pages[i]?.svg).length}, reused versions ${undone.preview.pages.filter((page) => versions(before).includes(page.version)).length}`);
  // Removing pages
  const cut = await engine.compile({ ...files, [file]: text.slice(0, at) + "\n\\end{document}\n" }, undefined);
  console.log(`\\end{document} in the middle: pages ${cut.preview.pages.length}, tail ${cut.tailPending}`);
  const bounded = await engine.compile(files, [p, p]);
  console.log(`then restored with viewport [${p},${p}]: pages ${bounded.preview.pages.length}, tail ${bounded.tailPending}`);
  let rest = bounded;
  while (rest?.tailPending) rest = await engine.continueTail();
}, early);
if (has("commands")) await s.page.evaluate(async () => {
  const t = performance.now();
  const commands = await session.engine.commands();
  const ms = performance.now() - t;
  const plain = commands.filter((c) => /^[A-Za-z]+\*?$/.test(c.name));
  const by = {}; for (const c of commands) by[c.kind] = (by[c.kind] ?? 0) + 1;
  console.log(`commands ${commands.length} in ${Math.round(ms)} ms; only letters ${plain.length}; kinds ${JSON.stringify(by)}; empty names ${commands.filter((c) => c.name === "").length}; environments ${commands.filter((c) => c.name.startsWith("end") && commands.some((d) => d.name === c.name.slice(3))).length}`);
  console.log(JSON.stringify(["section", "includegraphics", "frac", "newcommand", "cite", "vivado", "cost", "UU"].map((name) => commands.find((c) => c.name === name)).filter(Boolean)));
});
if (has("search")) await s.page.evaluate(async () => {
  await session.settleTail();
  let tried = 0, found = 0, samePath = 0, sameLine = 0, near = 0; const forward = []; const back = [];
  for (const [path, text] of session.files) {
    if (typeof text !== "string" || !path.endsWith(".tex")) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length && tried < 200; i += 3) {
      if (!/^[A-Z][^%\\]{40,}/.test(lines[i])) continue;
      tried++;
      let t = performance.now();
      const hit = await session.engine.forwardSearch(path, i + 1); forward.push(performance.now() - t);
      if (!hit) continue;
      found++;
      const { rect } = hit; t = performance.now();
      const spot = await session.engine.backwardSearch(rect.pageIndex, rect.hBp + 5, rect.vBp - 2); back.push(performance.now() - t);
      if (spot?.path === path) samePath++;
      if (spot?.path === path && spot.line === i + 1) sameLine++;
      if (spot?.path === path && Math.abs(spot.line - i - 1) <= 2) near++;
    }
  }
  const median = (v) => v.sort((a, b) => a - b)[v.length >> 1].toFixed(1);
  console.log(`search: tried ${tried} prose lines in several files, found ${found}, back to same file ${samePath}, same line ${sameLine}, within 2 lines ${near}; median ${median(forward)} / ${median(back)} ms`);
});
if (has("live")) await s.page.evaluate(async (file) => {
  const { engine } = session;
  const base = { ...session.input() };
  const median = (v) => v.sort((a, b) => a - b)[v.length >> 1].toFixed(2);
  for (const size of [0, 1e6, 4e6]) {
    // A big unused file shows the cost of the text itself.
    let text = session.files.get(file);
    if (size) text += "\n\\endinput\n" + "% padding padding padding padding padding\n".repeat(size / 42);
    const at = text.indexOf(". ", 3000) + 1;
    const out = {};
    for (const kind of ["whole", "live"]) {
      let current = text; let live = null;
      const post = []; const total = [];
      if (kind === "live") live = new s2.LiveText((from, to) => current.slice(from, to));
      await engine.compile({ ...base, [file]: live ?? current }, [0, 0]);
      for (let i = 0; i < 15; i++) {
        const t = performance.now();
        // The text arrives as a new string, as from Y.Text.
        current = current.slice(0, at) + "x" + current.slice(at);
        live?.changed(at, at, 1);
        current.charCodeAt(at);
        const promise = engine.compile({ ...base, [file]: live ?? current }, [0, 0]);
        post.push(performance.now() - t);
        await promise;
        total.push(performance.now() - t);
      }
      out[kind] = `${median(post)} ms before sending, ${median(total)} ms in all`;
    }
    console.log(`${file} of ${Math.round(text.length / 1000)} kB: whole ${out.whole}; LiveText ${out.live}`);
  }
}, late);
if (has("export")) {
  const pdf = await s.page.evaluate(async () => {
    const steps = []; const t = performance.now();
    const before = session.engine; const refs = (r) => r.preview.diagnostics.filter((d) => /undefined/i.test(d.message)).length;
    const pending = refs(session.last);
    const e = await before.exportPdf((step) => steps.push(`${step.phase}${step.pass ?? ""}@${Math.round(performance.now() - t)}`));
    console.log(`export ${Math.round(performance.now() - t)} ms, passes ${e.passes}, unsettled ${e.unsettled}, xdvipdfmx ${Math.round(e.elapsedMs)} ms, ${e.pdf.length} bytes, pages ${e.result.preview.pages.length}; steps ${steps.join(" ")}; "undefined" warnings ${pending} -> ${refs(e.result)}`);
    const again = performance.now(); const f = await before.exportPdf();
    console.log(`export again ${Math.round(performance.now() - again)} ms, passes ${f.passes}`);
    let binary = ""; for (let i = 0; i < e.pdf.length; i += 32768) binary += String.fromCharCode(...e.pdf.subarray(i, i + 32768));
    return btoa(binary);
  });
  writeFileSync(join(here, ".work", `${doc}.pdf`), Buffer.from(pdf, "base64"));
  console.log("memory after export", JSON.stringify(await s.memory()));
}
if (image && has("image")) await s.page.evaluate(async (path) => {
  const bytes = session.files.get(path);
  const t = performance.now();
  const files = { ...session.input(), [path]: bytes.slice() };
  const r = await session.engine.compile(files, [0, 0]);
  console.log(`one image replaced by a copy: ${Math.round(performance.now() - t)} ms, shipped ${r.stats.shipouts}, pages ${r.preview.pages.length}, tail ${r.tailPending}, "undefined" warnings ${r.preview.diagnostics.filter((d) => /undefined/i.test(d.message)).length}`);
}, image);
console.log(s.problems.join("\n"));
await s.close();
