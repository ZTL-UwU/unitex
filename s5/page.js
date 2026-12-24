export async function run({ mode, samples }) {
  let worker = new Worker("/worker.js?" + mode, { type: "module" })
  const receive = () =>
    new Promise((resolve, reject) => {
      worker.onmessage = (e) => resolve(e.data)
      worker.onerror = (e) => reject(Error(e.message))
    })
  const send = (data) => {
    worker.postMessage(data)
    return receive()
  }
  const compiler = await receive()
  const start = performance.now()
  const lib = await import("/renderer.js")
  const wasm = await lib.default({ module_or_path: "/renderer.wasm" })
  const r = await new lib.TypstRendererBuilder().build()
  const session = r.create_session()
  const ctx = document.querySelector("canvas").getContext("2d", { willReadFrequently: true })
  console.log("startup", compiler, performance.now() - start)
  if (mode === "packages") {
    const cetz = '#import "@preview/cetz:0.3.4"\n#cetz.canvas({cetz.draw.circle((0,0),radius:1)})'
    const oxi = '#import "@preview/oxifmt:0.2.1"\nHello'
    for (const source of [cetz, oxi, cetz + "!", '#import "@preview/ctheorems:2.0.0"']) {
      if (source === oxi) await window.offline()
      const { result, ...rest } = await send({ source })
      console.log(source.slice(0, 28), result?.length, JSON.stringify(rest))
    }
    return
  }
  function draw(data, s = session, action = "merge") {
    ctx.reset()
    r.manipulate_data(s, action, data)
    const opts = new lib.RenderPageImageOptions()
    opts.background_color = "#ffffff"
    opts.page_off = 0
    opts.pixel_per_pt = 1
    return r.render_page_to_canvas(s, ctx, opts)
  }
  if (+mode || mode === "evict") {
    const tail = Array.from(
      { length: +mode || 100 },
      (_, i) => "\n\n= Section " + i + "\n#lorem(200)"
    ).join("\n#pagebreak()\n")
    const times = []
    for (let i = 0; i <= 200; i++) {
      const t = performance.now()
      const { result, mem } = await send({ source: "Edit " + String(i).padStart(3, "0") + tail })
      await draw(result)
      ctx.getImageData(0, 0, 1, 1)
      const dt = performance.now() - t
      if (i) times.push(dt)
      if (!i || i === 200)
        console.log(
          i,
          session.pages_info.page_count,
          dt,
          result.length,
          mem,
          wasm.memory.buffer.byteLength
        )
      if (!i || i === 200)
        console.log(
          "ink",
          ctx.getImageData(0, 0, 596, 842).data.filter((v, i) => i % 4 === 0 && v < 128).length
        )
    }
    times.sort((a, b) => a - b)
    console.log("median p95", (times[99] + times[100]) / 2, times[189])
    return
  }
  // probes
  if (["vector", "raw", "strip"].includes(mode)) {
    const a = await send({ source: "A" })
    const b = await send({ source: "B\n#pagebreak()\nnew glyphs XYZ" })
    const c = await send({ source: "C\n#pagebreak()\nnew glyphs XYZ", full: true })
    const pixels = () => {
      const bytes = ctx.getImageData(0, 0, 596, 842).data
      console.log("ink", bytes.filter((v, i) => i % 4 === 0 && v < 128 && bytes[i + 3] > 0).length)
      return ctx.canvas.toDataURL()
    }
    await draw(a.result)
    await draw(b.result)
    await draw(c.result)
    const good = pixels()
    console.log("ordered", session.pages_info.page_count, good.length)
    if (r.hit_canvas_page_bound)
      console.log("hit", JSON.stringify(r.hit_canvas_page_bound(session, 0, 73, 73)))
    const fresh = await send({ reset: true })
    await draw(
      mode === "raw" ? c.full : mode === "strip" ? c.full.slice(4) : fresh.result,
      r.create_session(),
      "reset"
    )
    console.log("full equal", good === pixels())
    await draw(b.result)
    console.log("stale equal", good === pixels())
    const skipped = r.create_session()
    await draw(a.result, skipped)
    try {
      await draw(c.result, skipped)
      console.log("skipped", good === pixels())
      const opts = new lib.RenderPageImageOptions()
      opts.page_off = 1
      opts.pixel_per_pt = 1
      await r.render_page_to_canvas(skipped, ctx, opts)
      console.log("second", pixels().length)
    } catch (e) {
      console.log("skipped error", String(e))
    }
    return
  }
  if (mode === "stop") {
    for (const source of [
      "#while true {}",
      "#let x = true\n#while x {}",
      "#let n = 0\n#for i in range(10000000) { n += i }",
      "crash",
    ]) {
      const result = await Promise.race([
        send({ source }).catch((e) => String(e)),
        new Promise((resolve) => setTimeout(() => resolve("watchdog"), 100)),
      ])
      console.log(source, JSON.stringify(result).slice(0, 280))
      worker.terminate()
      worker = new Worker("/worker.js?stop", { type: "module" })
      await receive()
      console.log("recovered", (await send({ source: "ok" })).result.length)
    }
    return
  }
  const out = await send({ source: "Selectable #repr(sys.version)", full: true })
  await draw(out.result)
  const pdf = Array.from((await send({ pdf: true })).result)
  for (const [id, files] of Object.entries(samples)) {
    const { result, ...rest } = await send({ files })
    if (result) r.manipulate_data(session, "merge", result)
    if (id === "typst-cjk") {
      const p = await send({ pdf: true })
      console.log("CJK PDF", await window.extract(Array.from(p.result)))
    }
    console.log(id, result ? session.pages_info.page_count : "error", JSON.stringify(rest))
  }
  for (const source of [
    "first\né😀 #nosuch",
    "first\né😀 #let foo-bar = 2\n#foo_bar",
    "#let a = 1\n#a()",
  ])
    console.log(JSON.stringify(await send({ source })).slice(0, 400))
  return pdf
}
