import { open, serve } from "./browser.ts";
const { server, url } = await serve();
const d = await open(process.argv[2] ?? "firefox", url);
try {
  console.log(d.version, "EditContext", await d.run((s3) => s3.editContextSupported));
  for (const ec of [true, false]) {
    console.log("option", ec, "->", await d.run((s3, ec) => s3.setup("one\nAAA|BBB\nlast", ec, "hold"), ec));
    for (const p of ["n", "ni"]) { await d.preedit(p); await d.settle(); }
    await d.commit("你好"); await d.settle();
    const s: any = await d.run((s3) => s3.state());
    console.log(JSON.stringify(s.a), s.caret, s.inComposition);
    for (const l of s.log) console.log("  ", l.type, JSON.stringify(l.detail));
  }
} finally { await d.close(); await server.close(); }
