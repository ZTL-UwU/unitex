// node pack3.mjs <doc>: everything both workers read in a Node run with --record, in one file.
import fs from "node:fs"; import path from "node:path"
const [doc] = process.argv.slice(2), W = path.resolve(import.meta.dirname, ".."), { seen, tools } = JSON.parse(fs.readFileSync(`${W}/runs3/${doc}.seen.json`)), chunks = [], index = []; let at = 0
const add = (name, data) => { index.push([name, at, data.length]); chunks.push(data); at += data.length }
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
for (const p of seen) if (!p.startsWith("/var/lib/texmf/web2c")) add(p, fs.readFileSync(p))
for (const p of files(W + "/fontcache")) if (!p.endsWith(".part")) add("/var/lib/texmf/luatex-cache" + p.slice((W + "/fontcache").length), fs.readFileSync(p))
const tex = path.resolve(W, "../rtex-core/tex"); for (const p of files(tex)) add("/rtex/tex" + p.slice(tex.length), fs.readFileSync(p))
const dir = `${W}/docs/${doc}`, skip = /\.(aux|log|toc|out|idx|ind|ilg|blg|lof|lot|synctex\.gz)$|^\.git|^labs\/|\.svg$/
for (const p of files(dir)) { const n = p.slice(dir.length + 1); if (!skip.test(n)) add("project:" + n, fs.readFileSync(p)) }
fs.writeFileSync(`${W}/packs/r3-${doc}.bin`, Buffer.concat(chunks)); fs.writeFileSync(`${W}/packs/r3-${doc}.json`, JSON.stringify({ index, tools })); console.log(doc, index.length, "files", (at / 1e6).toFixed(1), "MB")
