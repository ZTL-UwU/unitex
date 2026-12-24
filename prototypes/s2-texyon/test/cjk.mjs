// Chinese text with fonts by name, by file name, from the bundle and from the project.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, here, load, start } from "../lib.mjs";
const { font } = args();
const out = join(here, ".work/fonts"); mkdirSync(out, { recursive: true });
const s = await start();
console.log("## cjk", s.version, "load", load().join(" "));
const cases = {
  "ctexart, no options": "\\documentclass{ctexart}\n",
  "xeCJK, no font set": "\\documentclass{article}\n\\usepackage{xeCJK}\n",
  "xeCJK, FandolSong-Regular.otf": "\\documentclass{article}\n\\usepackage{xeCJK}\\setCJKmainfont{FandolSong-Regular.otf}\n",
  "xeCJK, name FandolSong": "\\documentclass{article}\n\\usepackage{xeCJK}\\setCJKmainfont{FandolSong}\n",
  ...(font ? { "xeCJK, font file in the project": "\\documentclass{article}\n\\usepackage{xeCJK}\\setCJKmainfont{own.otf}[Path=fonts/]\n" } : {}),
};
const own = font ? readFileSync(font).toString("base64") : null;
for (const [name, preamble] of Object.entries(cases)) {
  const r = await s.page.evaluate(async ([preamble, own]) => {
    let indexed; const ready = new Promise((resolve) => (indexed = resolve));
    globalThis.cjk ??= await s2.TexyonEngine.create({ raster: true, bundleUrl: location.origin + "/bundle/ok/texlive2026.ttb", onLog: (l) => { if (/bundle ready/.test(l.message)) indexed(); } });
    if (!globalThis.cjkReady) { await ready; globalThis.cjkReady = true; }
    const files = { "main.tex": `${preamble}\\begin{document}\n你好，世界。Hello.\n\\end{document}\n` };
    if (own) files["fonts/own.otf"] = Uint8Array.from(atob(own), (c) => c.charCodeAt(0));
    const t = performance.now();
    const r = await cjk.compile(files, undefined, 2);
    const ms = Math.round(performance.now() - t);
    const [raster] = r.aborted ? [] : await cjk.raster([0], 2);
    let png = null;
    if (raster) { const c = new OffscreenCanvas(raster.bitmap.width, 500); c.getContext("2d").drawImage(raster.bitmap, 0, 0); png = btoa(String.fromCharCode(...new Uint8Array(await (await c.convertToBlob()).arrayBuffer()))); }
    return { png, ms, text: `${r.outcome}${r.aborted ? " aborted" : ""}, approximated ${r.stats.unsupportedPages}; ${r.preview.diagnostics.filter((d) => d.severity !== "info").map((d) => d.message.split("\n")[0]).slice(0, 3).join(" | ")}` };
  }, [preamble, own]);
  if (r.png) writeFileSync(join(out, `cjk-${Object.keys(cases).indexOf(name)}-live.png`), Buffer.from(r.png, "base64"));
  console.log(`${name.padEnd(34)} ${r.ms} ms, ${r.text.slice(0, 300)}`);
}
await s.close();
