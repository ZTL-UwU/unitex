// node mem.mjs <doc>...: what the core uses at each layout, in MB: in use, the most since the one before, and its whole memory.
import { Worker, MessageChannel } from "node:worker_threads"; import { MAIN } from "./bench.js"
const run = (doc) => new Promise((end) => {
  const { port1, port2 } = new MessageChannel(), t = performance.now(), out = []; let ready = 0
  const on = (m) => { if (m.ready && ++ready === 2) core.postMessage({ open: { main_file: MAIN[doc], fast_budget_ms: 50, debounce_ms: 300 } }); if (m.log) console.log(doc, m.log.slice(0, 500)); if (m.memory) out.push(m.memory)
    if (m.event) { const v = JSON.parse(m.event); if (v.event === "LayoutUpdate" && v.convergence.state !== "Converging") { console.log(doc, Math.round((performance.now() - t) / 1000) + " s", v.pages_total, "pages;", v.eligible_paragraphs.length, "live;", out.map((m) => m.join("/")).join("  "), v.convergence.state); core.terminate(); passes.terminate(); end() } } }
  const start = (role, port) => { const w = new Worker(import.meta.dirname + "/node-worker.mjs", { workerData: { role, port, doc, record: false, skip: [] }, transferList: [port] }); w.on("message", on); return w }
  const core = start("core", port1), passes = start("passes", port2)
})
await Promise.all(process.argv.slice(2).map(run))
