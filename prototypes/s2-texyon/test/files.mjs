// A project file that is deleted while the engine is open.
import { load, start } from "../lib.mjs";
const s = await start();
s.page.on("console", (message) => { if (message.type() === "log") console.log(message.text()); });
console.log("## files", s.version, "load", load().join(" "));
await s.page.evaluate(async () => {
  const doc = (body, head = "") => `\\documentclass{article}\n\\usepackage{graphicx}${head}\n\\begin{document}\nHello\n${body}\n\\end{document}`;
  const show = (r) => `${r.outcome}${r.aborted ? ` aborted (${r.aborted})` : ""}, ${r.preview.pages.length}p, shipped ${r.stats.shipouts}, ${(r.preview.pages[0]?.svg ?? "").length} bytes svg; ${r.preview.diagnostics.filter((d) => d.severity !== "info").map((d) => `${d.severity} ${d.path}:${d.line} ${d.message.split("\n")[0]}`).slice(0, 2).join(" | ")}`;
  const engine = await s2.TexyonEngine.create({});
  const go = async (name, files) => console.log(name.padEnd(46), show(await engine.compile(files, undefined).catch((e) => { throw e; })));
  const main = doc("\\input{part}");
  await go("with part.tex", { "main.tex": main, "part.tex": "Part." });
  await go("part.tex deleted", { "main.tex": main });
  await go("then a word typed after the \\input", { "main.tex": doc("\\input{part}\nmore") });
  await go("then a word typed before the \\input", { "main.tex": doc("word\n\\input{part}\nmore") });
  await go("then the preamble changed", { "main.tex": doc("\\input{part}", "\n%") });
  await go("part.tex back", { "main.tex": doc("\\input{part}", "\n%"), "part.tex": "Part." });
  const canvas = new OffscreenCanvas(10, 10); canvas.getContext("2d").fillRect(0, 0, 5, 5);
  const png = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  const image = doc("\\includegraphics{a.png}");
  await go("with a.png", { "main.tex": image, "a.png": png });
  await go("a.png deleted", { "main.tex": image });
  await go("a.png back", { "main.tex": image, "a.png": png });
  await engine.close();
});
await s.close();
