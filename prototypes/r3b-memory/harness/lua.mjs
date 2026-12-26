// node lua.mjs <doc> <pause>: Lua's own memory in a full run beside the engine's.
import { Worker, MessageChannel } from "node:worker_threads"; import { MAIN } from "./bench.js"
const [doc] = process.argv.slice(2), { port1, port2 } = new MessageChannel(), start = (role, port) => { const w = new Worker(import.meta.dirname + "/node-worker.mjs", { workerData: { role, port, doc, record: false, skip: [] }, transferList: [port] }); w.on("message", (m) => { if (m.ready && ++n === 2) core.postMessage({ open: { main_file: MAIN[doc], fast_budget_ms: 50, debounce_ms: 300 } }); if (m.note) console.log(m.note); if (m.pass) { console.log("run", Math.round(m.pass), JSON.stringify(m.from[4])); process.exit(0) } }); return w }
let n = 0; const core = start("core", port1), passes = start("passes", port2)
