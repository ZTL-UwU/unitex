import fs from "node:fs"; import path from "node:path"
const [out, ...dirs] = process.argv.slice(2), index = [], chunks = []; let at = 0
for (const spec of dirs) { const [dir, to] = spec.split("="); const list = fs.statSync(dir).isFile() ? [["", dir]] : fs.readdirSync(dir, { recursive: true }).map((r) => ["/" + r, path.join(dir, r)])
  for (const [rel, f] of list) if (fs.statSync(f).isFile()) { const d = fs.readFileSync(f); index.push([to + rel, at, d.length]); chunks.push(d); at += d.length } }
fs.writeFileSync(out + ".bin", Buffer.concat(chunks)); fs.writeFileSync(out + ".json", JSON.stringify(index)); console.log(out, index.length, (at/1e6).toFixed(1))
