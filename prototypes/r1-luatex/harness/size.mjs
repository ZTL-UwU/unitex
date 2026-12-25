import fs from "node:fs"; import zlib from "node:zlib"
const load = (n) => [JSON.parse(fs.readFileSync(`packs/${n}.json`)), fs.readFileSync(`packs/${n}.bin`)]
const groups = {}, seen = new Set()
for (const n of ["wfmt", "cache", "fmt", process.argv[2]]) { const [idx, b] = load(n); for (const [f, at, len] of idx) { if (seen.has(f) || f.startsWith("/doc/")) continue; seen.add(f)
  const g = f.endsWith("ls-R") ? "ls-R" : n === "wfmt" ? "format" : /names\.lu/.test(f) ? "font index" : n === "cache" ? (f.endsWith(".luc") ? "font cache (bytecode)" : "font cache (text, not needed)") : /\/fonts\//.test(f) ? "fonts" : /luatex|lua/.test(f) ? "lua" : "tex"
  ;(groups[g] ??= []).push(b.subarray(at, at + len)) } }
for (const [g, c] of Object.entries(groups)) { const all = Buffer.concat(c), z = zlib.zstdCompressSync(all, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 } }); console.log(g.padEnd(32), c.length, "files", (all.length / 1e6).toFixed(1), "MB,", (z.length / 1e6).toFixed(1), "MB zstd") }
