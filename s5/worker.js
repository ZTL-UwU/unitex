const start = performance.now()
const lib = await import("/web-compiler.js")
const wasm = await lib.default({ module_or_path: "/web-compiler.wasm" })
const b = new lib.TypstCompilerBuilder()
const mode = location.search.slice(1),
  probe = mode === "probe"
if (probe) {
  const bare = new lib.TypstCompilerBuilder()
  bare.set_dummy_access_model()
  console.log("bare", JSON.stringify((await bare.build()).get_loaded_fonts()))
}
if (probe || mode === "nocjk" || mode === "packages") {
  const { MemoryAccessModel } = await import("/fs/memory.mjs")
  const { FetchPackageRegistry } = await import("/fs/package.mjs")
  const { withAccessModel, withPackageRegistry } = await import("/options.init.mjs")
  const am = new MemoryAccessModel()
  const reg = new FetchPackageRegistry(am)
  reg.resolvePath = ({ name, version }) => "/" + name + "-" + version
  const pull = reg.pullPackageData.bind(reg)
  reg.pullPackageData = (spec) => {
    console.log("pull", reg.resolvePath(spec))
    try {
      return pull(spec)
    } catch {
      return undefined
    }
  }
  await withAccessModel(am)(null, { builder: b })
  await withPackageRegistry(reg)(null, { builder: b })
} else b.set_dummy_access_model()
for (const name of [
  "LibertinusSerif-Regular",
  "LibertinusSerif-Bold",
  "NewCMMath-Regular",
  ...(probe ? ["cjk"] : []),
])
  await b.add_raw_font(new Uint8Array(await (await fetch("/" + name)).arrayBuffer()))
const c = await b.build()
const state = c.create_incr_server()
postMessage(performance.now() - start)
onmessage = ({ data: { source, files, pdf, full, reset } }) => {
  if (source === "crash") throw new Error("injected failure")
  if (files) {
    c.reset_shadow()
    for (const [path, bytes] of Object.entries(files))
      c.map_shadow(
        "/" + path,
        Uint8Array.from(atob(bytes), (x) => x.charCodeAt(0))
      )
  }
  if (source) c.add_source("/main.typ", source)
  if (reset) state.reset()
  const w = c.snapshot("/", "/main.typ")
  const diag = w.compile(0, 3)
  if (probe) console.log("compile", JSON.stringify(diag))
  const out = pdf ? w.get_artifact(1, 3) : w.incr_compile(state, 3)
  w.free()
  if (mode === "evict") c.evict_cache(10)
  postMessage({
    ...out,
    diagnostics: diag.diagnostics,
    full: full && state.current(),
    mem: wasm.memory.buffer.byteLength,
  })
}
