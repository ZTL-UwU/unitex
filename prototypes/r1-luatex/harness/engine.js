// Runs one LuaTeX job in a fresh instance. Shared by Node and browser workers.
export async function job(create, { module, packs, args, env = {}, keep = [], onlog }) {
  const t0 = performance.now(); let out = ""
  const print = (s) => { out += s + "\n"; onlog?.(s) }
  const M = await create({ noInitialRun: true, noExitRuntime: true, thisProgram: "/usr/bin/luahbtex", print, printErr: print,
    instantiateWasm: (imports, done) => { WebAssembly.instantiate(module, imports).then((i) => done(i, module)); return {} },
    preRun: [(M) => Object.assign(M.ENV, { HOME: "/home/user", SOURCE_DATE_EPOCH: "1700000000", FORCE_SOURCE_DATE: "1", LC_ALL: "C", ...env })] })
  const { FS } = M, dirs = new Set(["/"])
  const mk = (d) => { if (dirs.has(d)) return; mk(d.slice(0, d.lastIndexOf("/")) || "/"); try { FS.mkdir(d) } catch {} dirs.add(d) }
  const put = (name, data) => { mk(name.slice(0, name.lastIndexOf("/")) || "/"); FS.writeFile(name, data, { canOwn: true }) }
  put("/usr/bin/luahbtex", new Uint8Array(1)); mk("/doc"); mk("/home/user/.texlive/texmf-var")
  for (const { index, bytes } of packs) for (const [name, at, n] of index) put(name, bytes.subarray(at, at + n))
  FS.chdir("/doc")
  const t1 = performance.now(); let code
  try { code = M.callMain([...args]) } catch (e) { code = e?.status ?? String(e?.stack ?? e) }
  const t2 = performance.now(), files = {}
  const walk = (d, visit) => { for (const n of FS.readdir(d)) { if (n === "." || n === "..") continue; const p = d + "/" + n; FS.isDir(FS.stat(p).mode) ? walk(p, visit) : visit(p) } }
  for (const k of keep) try { FS.isDir(FS.stat(k).mode) ? walk(k, (p) => (files[p] = FS.readFile(p))) : (files[k] = FS.readFile(k)) } catch {}
  return { code, setup: t1 - t0, run: t2 - t1, heap: M.HEAPU8.length, files, out }
}
