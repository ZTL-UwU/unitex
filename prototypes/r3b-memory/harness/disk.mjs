// The real disk under a Store, for Node: read only, and read when needed.
import fs from "node:fs"
export function underlay(store, tops, project) {
  const all = project ? [...tops, project.at] : tops, under = (p) => all.some((t) => p === t || p.startsWith(t + "/")), above = (p) => all.some((t) => t.startsWith(p === "/" ? "/" : p + "/")), seen = new Set()
  const real = (p) => (project && (p === project.at || p.startsWith(project.at + "/")) ? project.dir + p.slice(project.at.length) : p), hidden = (p) => project && p.startsWith(project.at + "/") && project.skip.test(p.slice(project.at.length + 1))
  const lower = (path, s) => {
    if ((!under(path) && !above(path)) || hidden(path)) return null
    if (above(path)) { const d = s.dir(); d.lower = true; return d }
    const at = real(path); let st; try { st = fs.statSync(at) } catch { return null }
    if (st.isDirectory()) { const d = s.dir(); d.lower = true; d.mtime = st.mtimeMs; return d }
    if (!s.listing) seen.add(at)
    const f = s.lazy(st.size, (from = 0, to = st.size) => { seen.add(at); const d = new Uint8Array(to - from), fd = fs.openSync(at); fs.readSync(fd, d, 0, d.length, from); fs.closeSync(fd); return d }, path); f.mtime = st.mtimeMs; return f
  }
  lower.list = (path) => { try { return fs.readdirSync(real(path)).filter((n) => { const p = path === "/" ? "/" + n : path + "/" + n; return (under(p) || above(p)) && !hidden(p) }) } catch { return [] } }
  lower.seen = seen; store.lower = lower; store.root.lower = true
}
