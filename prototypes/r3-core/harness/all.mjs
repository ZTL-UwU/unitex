// Every test of the core as WebAssembly, each in its own process: node all.mjs <out.json> [jobs] [filter]
import { spawn, spawnSync } from "node:child_process"; import fs from "node:fs"; import path from "node:path"
const [out, jobs = "5", only = ""] = process.argv.slice(2), dir = import.meta.dirname, D = path.resolve(dir, "../../rtex-core/target/wasm32-wasip1/release/deps")
const log = fs.readFileSync(path.resolve(dir, "../../wasm-build.log"), "utf8"), files = [...log.matchAll(/Executable .*\/([\w-]+\.wasm)\)/g)].map((m) => m[1])
const list = files.flatMap((f) => spawnSync("node", [dir + "/test.mjs", D + "/" + f, "--list"], { encoding: "utf8" }).stdout.split("\n").filter((l) => l.endsWith(": test")).map((l) => ({ file: f, suite: f.replace(/-\w+\.wasm$/, ""), name: l.slice(0, -6) }))).filter((t) => (t.suite + "::" + t.name).match(only))
const limit = Number(process.env.LIMIT ?? 240) * 1000, results = []; let next = 0
await Promise.all(Array.from({ length: +jobs }, async () => { for (;;) { const t = list[next++]; if (!t) return
  const t0 = performance.now(); let text = ""
  const code = await new Promise((done) => { const p = spawn("node", [dir + "/test.mjs", D + "/" + t.file, "--test-threads=1", "--nocapture", "--exact", t.name], { stdio: ["ignore", "pipe", "pipe"] }); const kill = setTimeout(() => p.kill("SIGKILL"), limit); for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (text += d)); p.on("close", (c) => { clearTimeout(kill); done(c) }) })
  const r = { suite: t.suite, name: t.name, ok: code === 0, code, skip: /SKIP/.test(text), s: Math.round((performance.now() - t0) / 100) / 10 }; if (code !== 0) r.text = text.split("\n").filter((l) => !/wasm-function/.test(l)).join("\n").slice(-3000)
  results.push(r); fs.writeFileSync(out, JSON.stringify(results, null, 1)); if (code !== 0) console.log("FAIL", t.suite, t.name, code, r.s) } }))
console.log(`${results.length} tests, ${results.filter((r) => r.ok).length} passed, ${results.filter((r) => r.skip).length} skipped; ${results.reduce((a, r) => a + r.s, 0).toFixed(0)} s of work`)
