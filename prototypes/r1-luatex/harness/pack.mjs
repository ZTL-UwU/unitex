// node pack.mjs <out> <docdir> <main> <trace files...>: everything a run reads, in one file.
import fs from "node:fs"; import path from "node:path"
const [out, doc, main, ...traces] = process.argv.slice(2)
const files = new Set()
for (const t of traces) for (const l of fs.readFileSync(t, "utf8").split("\n")) if (l.startsWith("/") && !/^\/(proc|dev|sys)\//.test(l)) files.add(path.normalize(l))
for (const f of [...files]) if (f.endsWith(".luc") || f.endsWith("lualatex.fmt") || f.endsWith(".so")) { files.delete(f); }
const chunks = [], index = []; let at = 0
const add = (name, data) => { index.push([name, at, data.length]); chunks.push(data); at += data.length }
for (const f of files) if (!f.startsWith(doc) && fs.existsSync(f) && fs.statSync(f).isFile()) add(f, fs.readFileSync(f))
for (const e of fs.readdirSync(doc, { recursive: true, withFileTypes: true })) {
  const f = path.join(e.parentPath, e.name), rel = path.relative(doc, f)
  if (!e.isFile() || f.includes("/.git/")) continue
  if (rel === main + ".pdf" || rel === main + ".log") continue
  // Pictures only if the document reads them.
  if (/\.(pdf|png|jpe?g|eps|svg|tif|zip)$/i.test(f) && !files.has(f)) continue
  add("/doc/" + rel, fs.readFileSync(f))
}
fs.writeFileSync(out + ".bin", Buffer.concat(chunks)); fs.writeFileSync(out + ".json", JSON.stringify(index))
console.log(out, index.length, "files", (at / 1e6).toFixed(1), "MB")
