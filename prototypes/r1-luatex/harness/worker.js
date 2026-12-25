import create from "/web/lua.mjs"; import { job } from "/h/engine.js"
onmessage = async ({ data: { packs, args, keep, count } }) => {
  try {
    const t0 = performance.now()
    const bytes = await (await fetch("/web/lua.wasm")).arrayBuffer()
    const t1 = performance.now(), module = await WebAssembly.compile(bytes), t2 = performance.now()
    const load = async (n) => ({ index: await (await fetch(`/packs/${n}.json`)).json(), bytes: new Uint8Array(await (await fetch(`/packs/${n}.bin`)).arrayBuffer()) })
    const loaded = await Promise.all(packs.map(load)), runs = []
    for (let i = 0; i < (count ?? 1); i++) {
      // The first run is with the quick code of the engine's first tier.
      const r = await job(create, { module, packs: loaded.map(({ index, bytes }) => ({ index, bytes: count > 1 ? bytes.slice() : bytes })), args, keep })
      const pdf = Object.values(r.files)[0]
      runs.push({ code: r.code, setup: Math.round(r.setup), run: Math.round(r.run), heapMB: Math.round(r.heap / 1048576), pdf: pdf?.length })
      if (i === 0) var sent = pdf
    }
    postMessage({ compile: Math.round(t2 - t1), runs, pdf: sent })
  } catch (e) { postMessage({ error: String(e?.stack ?? e) }) }
}
