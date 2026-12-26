// node bench.mjs <doc> [stations] [--record]: the edits in Node, with two worker threads.
import { Worker, MessageChannel } from "node:worker_threads"; import fs from "node:fs"; import { Client, bench, table, three, SITES, MAIN } from "./bench.js"
const [doc, stations = "3"] = process.argv.slice(2), record = process.argv.includes("--record"), W = import.meta.dirname + "/..", now = () => performance.now()
const { port1, port2 } = new MessageChannel(), skip = []
const start = (role, port) => { const w = new Worker(import.meta.dirname + "/node-worker.mjs", { workerData: { role, port, doc, record, skip }, transferList: [port] }); w.on("error", (e) => { console.error(role, e); process.exit(1) }); return w }
const core = start("core", port1), passes = start("passes", port2), c = new Client((m) => core.postMessage(m), now)
let ready = 0; const both = new Promise((r) => { for (const w of [core, passes]) w.on("message", (m) => (m.ready && ++ready === 2 ? r() : c.on(m))) })
const stats = (w) => new Promise((r) => { c.onStats = r; w.postMessage({ stats: true }) })
await both; const t0 = now(); core.postMessage({ open: { main_file: MAIN[doc], fast_budget_ms: 50, debounce_ms: +(process.env.DEBOUNCE ?? 300) } })
const first = await new Promise((r) => c.onLayout.push(r)); console.log(`first layout ${Math.round(now() - t0)} ms, ${first.pages_total} pages, ${first.eligible_paragraphs.length} of ${first.placements.length} units may go live`)
await c.settle(300_000); console.log(`settled ${Math.round(now() - t0)} ms, passes ${JSON.stringify(c.passes)}`)
for (const p of new Set([...Object.values(SITES[doc]).flat(), MAIN[doc]])) c.files.set(p, fs.readFileSync(`${W}/docs/${doc}/${p}`, "utf8"))
const r = await bench(c, { doc, stations: +stations, report: (n) => console.log(`place ${n}, ${Math.round((now() - t0) / 1000)} s, ${c.records.length} edits; ${table(c.records).split("\n")[0]}`) }); await c.settle()
console.log(`${Math.round(r.ms / 1000)} s, missed ${r.missed}\n${table(c.records)}`)
const reasons = {}; for (const e of c.records) if (e.by === "layout") for (const x of [e.routed + ": " + [...(e.reasons ?? []), ...(e.waits ?? [])].join("; ")]) reasons[x] = (reasons[x] ?? 0) + 1
console.log("why not live", JSON.stringify(reasons, null, 1)); console.log("passes, busy ms", three(c.passes.map((p) => p[0])), "longest slice", three(c.passes.map((p) => p[1])), "MB back", three(c.passes.map((p) => p[2] / 1e6)))
console.log("layouts: took in the core", three(c.layouts.map((l) => l.took)), "bytes", three(c.layouts.map((l) => l.bytes))); console.log("slow turns of the core", three(c.slow.map((s) => s[0])), c.slow.length, JSON.stringify(c.slow.toSorted((a, b) => b[0] - a[0]).slice(0, 12)))
const a = await stats(core), b = await stats(passes); console.log("core", JSON.stringify({ ...a, seen: undefined, records: undefined }), "passes", JSON.stringify({ ...b, seen: undefined, records: undefined })); console.log("engine", JSON.stringify(c.events.slice(-12)), c.logs.slice(0, 5).join(""))
if (+stations) fs.writeFileSync(`${W}/runs3/node-${doc}.json`, JSON.stringify({ ...r, records: c.records, layouts: c.layouts, passes: c.passes, slow: c.slow, stats: [a, b].map((s) => ({ ...s, seen: undefined, records: undefined })), events: c.events })); const old = fs.existsSync(`${W}/runs3/${doc}.seen.json`) ? JSON.parse(fs.readFileSync(`${W}/runs3/${doc}.seen.json`)) : { seen: [], tools: {} }; if (record) fs.writeFileSync(`${W}/runs3/${doc}.seen.json`, JSON.stringify({ seen: [...new Set([...old.seen, ...a.seen, ...b.seen])], tools: { ...old.tools, ...a.records } }))
for (const w of [core, passes]) w.postMessage({ save: true }); setTimeout(() => process.exit(0), 3000)
