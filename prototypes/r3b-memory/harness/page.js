import { Client, bench, table, three, SITES, MAIN } from "./bench.js"
export async function run({ doc, stations, seed, flags = "" }) {
  const now = () => performance.now(), { port1, port2 } = new MessageChannel(); let t = now()
  const start = (role, port = new MessageChannel().port1) => { const w = new Worker("/h4/browser-worker.js", { type: "module" }); w.onerror = (e) => console.log(role, e.message); w.postMessage({ role, port, doc, flags }, [port]); return w }
  await new Promise((r) => { const w = start("fill"); w.onmessage = () => { w.terminate(); r() } }); const stored = now() - t; t = now()
  const core = start("core", port1), passes = start("passes", port2), c = new Client((m) => core.postMessage(m), now, (l) => console.log(l)); let ready = 0
  await new Promise((r) => { for (const w of [core, passes]) w.onmessage = ({ data }) => (data.ready && ++ready === 2 ? r() : c.on(data)) })
  const loaded = now() - t, t0 = now(); core.postMessage({ open: { main_file: MAIN[doc], fast_budget_ms: 50, debounce_ms: 300 } })
  const first = await new Promise((r) => c.onLayout.push(r)), firstMs = now() - t0; if (!flags.includes("first")) await c.settle(300_000); const settled = now() - t0; console.log(`first ${Math.round(firstMs)}, settled ${Math.round(settled)}, ${first.pages_total} pages, ${first.eligible_paragraphs.length} of ${first.placements.length} units`, c.logs.join(""))
  for (const p of new Set([...Object.values(SITES[doc]).flat(), MAIN[doc]])) c.files.set(p, await (await fetch(`/docs/${doc}/${p}`)).text())
  const r = await bench(c, { doc, stations, seed, report: (n) => console.log(`place ${n}, ${Math.round((now() - t0) / 1000)} s, ${c.records.length} edits; ${table(c.records).split("\n")[0]}`) }); if (!flags.includes("first")) await c.settle()
  const stats = (w) => new Promise((r) => { c.onStats = r; w.postMessage({ stats: true }) }), a = await stats(core), b = await stats(passes)
  return { ...r, stored, loaded, first: firstMs, settled, pages: first.pages_total, table: table(c.records), passes: three(c.passes.map((p) => p[0])), slice: three(c.passes.map((p) => p[1])), installs: three(c.layouts.map((l) => l.took)), slow: c.slow, records: c.records, layouts: c.layouts, allPasses: c.passes, stats: [a, b], events: c.events, logs: c.logs }
}
