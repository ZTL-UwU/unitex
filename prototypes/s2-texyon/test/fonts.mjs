// Which maths and text fonts the live pages can draw. Pictures go to .work/fonts, next to XeLaTeX's.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { here, load, start } from "../lib.mjs";
const setups = {
  default: "", amssymb: "\\usepackage{amsmath,amssymb}", mathpazo: "\\usepackage{mathpazo}", mathptmx: "\\usepackage{mathptmx}", newtx: "\\usepackage{newtxtext,newtxmath}", newpx: "\\usepackage{newpxtext,newpxmath}",
  txfonts: "\\usepackage{txfonts}", stix2: "\\usepackage{stix2}", fourier: "\\usepackage{fourier}", kpfonts: "\\usepackage{kpfonts}", libertinus: "\\usepackage{libertinust1math}", eulervm: "\\usepackage{eulervm}", mathdesign: "\\usepackage[charter]{mathdesign}", cmbright: "\\usepackage{cmbright}",
  "unicode-math": "\\usepackage{unicode-math}", T1: "\\usepackage[T1]{fontenc}", times: "\\usepackage[T1]{fontenc}\\usepackage{times}", palatino: "\\usepackage[T1]{fontenc}\\usepackage{palatino}", helvet: "\\usepackage[T1]{fontenc}\\usepackage[scaled]{helvet}\\renewcommand\\familydefault\\sfdefault", tgtermes: "\\usepackage[T1]{fontenc}\\usepackage{tgtermes}", ttPcr: "\\usepackage[T1]{fontenc}\\renewcommand\\ttdefault{pcr}\\renewcommand\\familydefault\\ttdefault",
};
const classes = { IEEEtran: "IEEEtran", acmart: "[sigconf,nonacm]{acmart}", llncs: "llncs", elsarticle: "elsarticle", "revtex4-2": "revtex4-2", beamer: "beamer", memoir: "memoir", scrartcl: "scrartcl", amsart: "amsart" };
const out = join(here, ".work/fonts");
mkdirSync(out, { recursive: true });
const s = await start();
console.log("## fonts", s.version, "load", load().join(" "));
for (const [name, preamble] of [...Object.entries(setups), ...Object.keys(classes).map((name) => [name, ""])]) {
  const choice = classes[name] ?? "article";
  const source = `\\documentclass${choice.startsWith("[") ? choice : `{${choice}}`}\n${preamble}\n\\pagestyle{empty}\n\\begin{document}\nPlain text, \\textbf{bold}, \\textit{italic} and \\textsc{Small}.\n\n$f : A \\to B$, $\\alpha \\le \\beta_1^2$, $\\sum_{i=0}^{n} \\int \\sqrt{x}\\, \\mathbf{R} \\equiv \\mathcal{F} \\left( \\frac{a}{b} \\right)$\n\\end{document}\n`;
  const r = await s.page.evaluate(async (source) => {
    const { TexyonEngine } = s2;
    let indexed; const ready = new Promise((resolve) => (indexed = resolve));
    globalThis.fontsEngine ??= await TexyonEngine.create({ raster: true, bundleUrl: location.origin + "/bundle/ok/texlive2026.ttb", onLog: (l) => { if (/bundle ready/.test(l.message)) indexed(); } });
    if (!globalThis.fontsReady) { await ready; globalThis.fontsReady = true; }
    const r = await fontsEngine.compile({ "main.tex": source }, undefined, 2);
    const [raster] = await fontsEngine.raster([0], 2);
    let png = null, ink = 0;
    if (raster) {
      const canvas = new OffscreenCanvas(raster.bitmap.width, 400); const context = canvas.getContext("2d");
      context.drawImage(raster.bitmap, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, 400);
      for (let i = 0; i < data.length; i += 4) if (data[i] < 128) ink++;
      const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
      png = btoa(String.fromCharCode(...bytes));
    }
    return { png, ink, approximated: r.stats.unsupportedPages, outcome: r.outcome, messages: r.messages.slice(0, 3), errors: r.preview.diagnostics.filter((d) => d.severity === "error").map((d) => d.message.split("\n")[0]).slice(0, 2) };
  }, source);
  if (r.png) writeFileSync(join(out, `${name}-live.png`), Buffer.from(r.png, "base64"));
  const dir = join(out, name); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "main.tex"), source);
  let native = "-";
  try {
    execFileSync("xelatex", ["-no-shell-escape", "-interaction=batchmode", "main.tex"], { cwd: dir, timeout: 60_000, stdio: "ignore" });
    execFileSync("pdftoppm", ["-r", "144", "-gray", "-f", "1", "-l", "1", "-singlefile", "main.pdf", "native"], { cwd: dir });
    const { readFileSync } = await import("node:fs");
    const raw = readFileSync(join(dir, "native.pgm")); const width = Number(raw.toString("latin1", 0, 30).split(/\s+/)[1]); const start = raw.length - width * 1584;
    native = 0; for (let i = start; i < start + width * 400; i++) if (raw[i] < 128) native++;
  } catch (error) { native = "failed"; }
  console.log(`${name.padEnd(13)} ink live ${r.ink}, native ${native}, approximated pages ${r.approximated}, ${r.outcome} ${r.errors.join(" | ")} ${JSON.stringify(r.messages).slice(0, 300)}`);
}
await s.close();
