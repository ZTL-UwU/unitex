// node die.mjs <doc>: how the live engine ends, up to a few seconds after the first layout.
import { Worker, MessageChannel } from "node:worker_threads"; import { MAIN } from "./bench.js"
const doc = process.argv[2], { port1, port2 } = new MessageChannel(); let ready = 0
const on = (m) => { if (m.ready && ++ready === 2) core.postMessage({ open: { main_file: MAIN[doc], fast_budget_ms: 50, debounce_ms: 300 } }); if (m.log) console.log("log", m.log.slice(0, 500))
  if (m.event) { const v = JSON.parse(m.event); if (v.event === "EngineState") console.log(JSON.stringify(v)); if (v.event === "LayoutUpdate") { console.log("layout"); setTimeout(() => process.exit(0), 9000) } } }
const start = (role, port) => { const w = new Worker(import.meta.dirname + "/node-worker.mjs", { workerData: { role, port, doc, record: false, skip: [] }, transferList: [port] }); w.on("message", on); return w }
const core = start("core", port1); start("passes", port2)
