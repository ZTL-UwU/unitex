// The real disk under a Store, for Node: read only, and read when needed.
import fs from "node:fs"
export function underlay(store, tops) {
  const under = (p) => tops.some((t) => p === t || p.startsWith(t + "/")), above = (p) => tops.some((t) => t.startsWith(p === "/" ? "/" : p + "/"))
  const seen = new Set()
  const lower = (path, s) => {
    if (!under(path) && !above(path)) return null
    let st; try { st = fs.statSync(path) } catch { return null }
    if (st.isDirectory()) { const d = s.dir(); d.lower = true; d.mtime = st.mtimeMs; return d }
    if (!s.listing) seen.add(path)
    const f = s.file(); f.size = st.size; f.mtime = st.mtimeMs; f.lazy = () => { seen.add(path); return new Uint8Array(fs.readFileSync(path)) }; return f
  }
  lower.list = (path) => { try { return fs.readdirSync(path).filter((n) => { const p = path === "/" ? "/" + n : path + "/" + n; return under(p) || above(p) }) } catch { return [] } }
  lower.seen = seen; store.lower = lower; store.root.lower = true
}
