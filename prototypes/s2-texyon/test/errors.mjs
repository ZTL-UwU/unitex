// Broken input, cancel, runaway documents and crashes. node test/errors.mjs --doc=hott
import { args, DOCS, load, start } from "../lib.mjs";
const { doc = "hott", file = "induction.tex", browser, parts = "broken,cancel,runaway,crash" } = args();
const s = await start({ browser });
s.page.on("console", (message) => console.log(message.text()));
const has = (part) => parts.split(",").includes(part);
console.log(`## ${doc} ${s.version} load`, load().join(" "));
if (has("broken") || has("cancel")) await s.page.evaluate(([doc, options]) => s2.open(doc, options), [doc, { ...DOCS[doc], mode: "raster" }]);
if (has("broken")) await s.page.evaluate(async ([file, only]) => {
  const { engine } = session;
  const files = session.input();
  const text = files[file];
  const at = text.indexOf(". ", (text.length / 2) | 0) + 1;
  const p = (await engine.forwardSearch(file, text.slice(0, at).split("\n").length)).rect.pageIndex;
  const finish = async (r) => { let last = r; while (last.tailPending) last = (await engine.continueTail()) ?? { ...last, tailPending: false }; return last; };
  await finish(await engine.compile(files, undefined));
  const clean = session.engine && (await engine.compile(files, undefined));
  console.log(`clean: ${clean.preview.pages.length} pages, ${clean.preview.diagnostics.filter((d) => d.severity === "error").length} errors`);
  for (const [name, broken] of Object.entries({
    "undefined command": " \\undefinedthing ", "open brace": " \\textbf{oops ", "open environment": "\n\\begin{itemize}\n\\item x\n", "open maths": " $x + ",
    "extra brace": " oops} ", "wrong end": "\n\\end{theorem}\n", "half begin": "\n\\begin{ite\n", "missing input": "\n\\input{nothing-here}\n", "unbalanced \\left": " $\\left( x$ ", "half \\begin{equation": "\n\\begin{equation} x_\n",
  })) {
    if (only && name !== only) continue;
    let t = performance.now();
    const r = await engine.compile({ ...files, [file]: text.slice(0, at) + broken + text.slice(at) }, [p, p]);
    const visible = performance.now() - t;
    const all = await finish(r);
    const whole = performance.now() - t;
    const errors = all.preview.diagnostics.filter((d) => d.severity === "error" && !clean.preview.diagnostics.some((c) => c.message === d.message && c.path === d.path));
    t = performance.now();
    const fixed = await engine.compile(files, [p, p]);
    const back = performance.now() - t;
    const settled = await finish(fixed);
    console.log(`${name.padEnd(24)} visible ${Math.round(visible)} ms, all ${Math.round(whole)} ms, ${all.preview.pages.length} pages, outcome ${all.outcome}, aborted ${all.aborted ?? "no"}, first error ${errors[0] ? `${errors[0].path}:${errors[0].line} ${errors[0].message.split("\n")[0].slice(0, 70)}` : "none"} (${errors.length}); fixed in ${Math.round(back)} ms -> ${settled.preview.pages.length} pages, errors ${settled.preview.diagnostics.filter((d) => d.severity === "error").length}`);
  }
  const line = text.slice(0, at).split("\n").length;
  console.log(`the broken text was put at ${file}:${line}`);
}, [file, args().only]);
if (has("cancel")) await s.page.evaluate(async () => {
  const { engine } = session;
  const files = session.input();
  const main = Object.keys(files).find((path) => /\\begin\{document\}/.test(files[path]) && /\\documentclass/.test(files[path]));
  const t = performance.now();
  const compile = engine.compile({ ...files, [main]: files[main].replace(/^\\begin\{document\}/m, "\\newcommand{\\stwo}{2}\n\\begin{document}") }).then((r) => `compile resolved at ${Math.round(performance.now() - t)} ms with ${r.preview.pages.length} pages, outcome ${r.outcome}, aborted ${r.aborted}`);
  await s2.sleep(300);
  const asked = performance.now() - t;
  await engine.cancel();
  console.log(`cancel asked at ${Math.round(asked)} ms, answered at ${Math.round(performance.now() - t)} ms; ${await compile}`);
  const r = await engine.compile(files, [0, 0]);
  console.log(`next compile after cancel: ${r.preview.pages.length} pages, ${r.outcome}`);
});
if (has("runaway") || has("crash")) await s.page.evaluate(async (has) => {
  const doc = (body, preamble = "") => ({ "main.tex": `\\documentclass{article}\n${preamble}\\begin{document}\nHello.\n${body}\n\\end{document}\n` });
  const limit = (promise, ms) => Promise.race([promise, s2.sleep(ms).then(() => "NO ANSWER in " + ms + " ms")]);
  const say = (r) => typeof r === "string" ? r : `${r.outcome}, ${r.preview.pages.length} pages, aborted ${r.aborted ?? "no"}, ${r.preview.diagnostics.filter((d) => d.severity === "error").map((d) => d.message.split("\n")[0]).slice(0, 2).join(" | ")}`;
  const cases = has.crash ? {
    "token bomb": doc("\\def\\x{\\x a}\\x"),
    "memory bomb": doc("\\def\\x{aaaaaaaaaa}\\loop\\edef\\x{\\x\\x}\\iftrue\\repeat"),
    "deep groups": doc("\\def\\x{{\\x}}\\x"),
    "\\input itself": { "main.tex": "\\documentclass{article}\\begin{document}\\input{a}\\end{document}", "a.tex": "x \\input{a}" },
    "endless pages": doc("\\loop x\\newpage\\iftrue\\repeat"),
    "bad png": { ...doc("\\includegraphics{a.png}", "\\usepackage{graphicx}\n"), "a.png": new Uint8Array(5000).fill(7) },
    "cut png": { ...doc("\\includegraphics{a.png}", "\\usepackage{graphicx}\n"), "a.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff, 8, 6, 0, 0, 0, 1, 2, 3, 4]) },
    "bad pdf": { ...doc("\\includegraphics{a.pdf}", "\\usepackage{graphicx}\n"), "a.pdf": new TextEncoder().encode("%PDF-1.5\n1 0 obj\n<< /Type /Catalog") },
    "no main file": { "other.tex": "x" },
    "empty main": { "main.tex": "" },
    "\\write18": doc("\\immediate\\write18{echo hello}\\input{|\"echo piped\"}"),
  } : {};
  for (const [name, files] of Object.entries(cases)) {
    const logs = [];
    let t = performance.now();
    const engine = await s2.TexyonEngine.create({ raster: true, onLog: (line) => logs.push(line.message) });
    const created = performance.now() - t;
    t = performance.now();
    const r = await limit(engine.compile(files, [0, 0], 1).catch((error) => `REJECTED ${error}`), 25_000);
    const took = performance.now() - t;
    const answered = typeof r !== "string" || !r.startsWith("NO ANSWER");
    let after = "not asked";
    if (answered) after = say(await limit(engine.compile(doc("Again."), undefined, 1).catch((error) => `REJECTED ${error}`), 8_000));
    const closed = await limit(engine.close().then(() => "closed"), 2_000);
    console.log(`${name.padEnd(14)} engine ready in ${Math.round(created)} ms; ${Math.round(took)} ms: ${say(r).slice(0, 260)}; same engine afterwards: ${after.slice(0, 160)}; close: ${closed}; log: ${logs.filter((l) => /panic|memory|abort|unreachable/i.test(l)).slice(0, 2).join(" / ").slice(0, 200)}`);
  }
}, { crash: has("crash") });
if (has("runaway")) await s.page.evaluate(async () => {
  // Our own worker around Texyon's: killing ours kills both.
  const make = () => new Promise((resolve) => { const worker = new Worker("/nested.js", { type: "module" }); worker.onmessage = () => resolve(worker); });
  const ask = (worker, files) => new Promise((resolve) => { worker.onmessage = ({ data }) => resolve(data); worker.postMessage({ files }); });
  const good = { "main.tex": "\\documentclass{article}\\begin{document}Hello\\end{document}" };
  const bad = { "main.tex": "\\documentclass{article}\\begin{document}\\def\\x{\\x}\\x\\end{document}" };
  let worker = await make();
  console.log("nested worker:", JSON.stringify(await ask(worker, good)));
  const answer = await Promise.race([ask(worker, bad), s2.sleep(3000).then(() => "no answer in 3 s")]);
  const t = performance.now();
  worker.terminate();
  worker = await make();
  const r = await ask(worker, good);
  console.log(`endless loop: ${JSON.stringify(answer)}; killed, new engine built the document in ${Math.round(performance.now() - t)} ms: ${JSON.stringify(r)}`);
  worker.terminate();
});
console.log(s.problems.join("\n"));
await s.close();
