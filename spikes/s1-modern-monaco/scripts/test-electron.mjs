// node scripts/test-electron.mjs [packaged|dev] [bundled|vendor] [checks|timing]
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"

const [mode = "packaged", variant = "bundled", part = "checks"] = process.argv.slice(2)
const root = join(import.meta.dirname, "..")
mkdirSync(join(root, "results"), { recursive: true })
const file = join(root, "results", `electron-${mode}-${variant}-${part}.json`)
rmSync(file, { force: true })
const bin = mode === "packaged" ? join(root, "out/s1-linux-x64/s1") : join(root, "node_modules/.bin/electron")
const profile = mkdtempSync(join(tmpdir(), "s1-"))
const runs = []
let o
// Timing: four cold profiles, then the last profile again.
for (let i = 0; i < (part === "timing" ? 5 : 1); i++) {
  const dir = part === "timing" && i === 4 ? join(profile, "3") : join(profile, String(i))
  const run = spawnSync(bin, mode === "packaged" ? [] : ["."], {
    cwd: root, timeout: 45000, encoding: "utf8",
    env: { ...process.env, S1_OUT: file, S1_VARIANT: variant, S1_PROFILE: dir, S1_PART: part, S1_QUERY: part === "timing" ? "?timing" : "" },
  })
  try { o = JSON.parse(readFileSync(file, "utf8")) } catch { console.log("no report", run.status, run.signal, run.stderr.slice(-2000)); process.exit(1) }
  runs.push({ ...o.times, sinceProcessStart: o.sinceProcessStart })
}
rmSync(profile, { recursive: true, force: true })
console.log(`### electron ${o.versions.electron} (chromium ${o.versions.chrome}) ${mode} ${variant}; packaged: ${o.packaged} ${o.appPath}`)
if (o.crashed || o.harness) console.log("CRASHED", o.crashed ?? "", o.harness ?? "")
if (part === "timing") console.log("runs, last one warm:", runs.map((r) => JSON.stringify(r)).join("\n"))
else {
  for (const [k, v] of Object.entries(o.results)) console.log(v.ok === undefined ? "info" : v.ok ? "ok  " : "FAIL", k, JSON.stringify(v.detail ?? ""))
  for (const k of ["seen", "renderer", "keys", "leak", "finish", "outside", "notFound", "failed"]) console.log(k, JSON.stringify(o[k]))
  console.log("csp", JSON.stringify(o.probe.csp), "errors", o.probe.errors.length, [...new Set(o.probe.errors)].slice(0, 3), "warnings", o.probe.warnings)
}
if (o.crashed || o.harness || o.failed.length || o.outside.length) process.exitCode = 1
