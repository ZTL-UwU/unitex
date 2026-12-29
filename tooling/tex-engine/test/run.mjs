/**
 * Runs the engine without TeX Live: a page with a rule, a pause between two
 * commands, questions to the host during a long loop, and a second run in the
 * same instance. Proves that it was put together well. What it does with
 * documents is tested elsewhere.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

const folder = process.argv[2]
const read = (name) => readFileSync(join(folder, name))
const { default: create } = await import(
  pathToFileURL(join(folder, "host.mjs")).href
)
const module = new WebAssembly.Module(read("host.wasm"))

// Check progress separately in TeX, string operations and Lua code.
const checks = String.raw`
\def\one{}\def\two{\one\one}\def\four{\two\two}\def\eight{\four\four}
\def\more{\eight\eight\eight\eight\eight\eight\eight\eight}
\def\many{\more\more\more\more\more\more\more\more}
\edef\expanded{\many\many\many\many\many\many\many\many}
\directlua{tex.host_wait()}
\directlua{local s = string.rep("a", 400000) assert(string.match(s,"a+") == s)}
\directlua{tex.host_wait()}
`

const page = String.raw`
\catcode"7B=1 \catcode"7D=2
\directlua{tex.enableprimitives("", tex.extraprimitives())}
\outputmode=1
\directlua{texio.write_nl("MARK before " .. os.getenv("SMOKE") .. string.char(10)) tex.host_wait()}
${checks}
\directlua{for i = 1, 3000000 do end texio.write_nl("MARK after" .. string.char(10))}
\shipout\hbox{\vrule width 10pt height 20pt}
\end
`
const environment = (name) => ({
  SOURCE_DATE_EPOCH: "1",
  TEXINPUTS: ".",
  SMOKE: name,
})

let lines = []
let ticks = 0
let pause = false
let fresh
const print = (line) => lines.push(line)
const engine = create({
  thisProgram: "/bin/luahbtex",
  print,
  printErr: print,
  tick: () => (ticks++, pause ? 1 : 0),
  preRun: [({ ENV }) => Object.assign(ENV, environment("first"))],
  beforeStart: ({ HEAPU8, stackSave, _sbrk }) => {
    fresh = { memory: HEAPU8.slice(0, _sbrk(0)), stack: stackSave() }
  },
  instantiateWasm: (imports, done) =>
    done(new WebAssembly.Instance(module, imports)),
})
assert.equal(engine.then, undefined, "the engine starts without a promise")
engine.FS.mkdir("/bin")
engine.FS.writeFile("/bin/luahbtex", "")
engine.FS.writeFile("/page.tex", page)
engine.FS.chdir("/")

function run(name) {
  lines = []
  ticks = 0
  const text = () => lines.join("\n")
  engine.callMain(["--ini", "--interaction=nonstopmode", "page.tex"])
  assert.equal(engine._host_waits(), 1, text())
  assert.ok(text().includes(`MARK before ${name}`), text())
  assert.doesNotMatch(text(), /MARK after/)

  for (const phase of ["expansions", "strings"]) {
    ticks = 0
    engine._host_sync_files()
    assert.equal(engine._host_go_on(), 1, text())
    assert.equal(engine._host_waits(), 1, text())
    assert.ok(ticks > 1, phase)
  }

  // The host asks for a pause, during the loop in Lua.
  ticks = 0
  pause = true
  engine._host_sync_files()
  assert.equal(engine._host_go_on(), 1, text())
  assert.equal(engine._host_waits(), 2, text())
  assert.ok(ticks > 0, "LuaTeX asks its host now and then")
  pause = false

  // This is how a program ends in Emscripten.
  assert.throws(
    () => engine._host_go_on(),
    (error) => error?.name === "ExitStatus" && error.status === 0,
    text()
  )
  assert.match(text(), /MARK after/)
  const pdf = Buffer.from(engine.FS.readFile("/page.pdf")).toString("latin1")
  assert.match(pdf, /^%PDF-[^]*%%EOF\n$/)
  engine.FS.unlink("/page.pdf")
  return pdf
}
const first = run("first")

// The same instance once more, as it was before its C library started.
for (const stream of [...engine.FS.streams])
  if (stream && stream.fd > 2) engine.FS.closeStream(stream.fd)
engine.HEAPU8.fill(0, 0, engine._sbrk(0))
engine.HEAPU8.set(fresh.memory)
engine.stackRestore(fresh.stack)
Object.assign(engine.ENV, environment("second"))
engine.startAgain()
assert.equal(run("second"), first, "two runs give the same PDF")

// It reads the memory of the engine, which is all that it imports.
const memory = new WebAssembly.Memory({ initial: 1 })
const { hash, high } = new WebAssembly.Instance(
  new WebAssembly.Module(read("hash.wasm")),
  { env: { memory } }
).exports
const of = () => [hash(0), high()].join()
const empty = of()
new Uint8Array(memory.buffer)[4095] = 1
assert.notEqual(of(), empty)
new Uint8Array(memory.buffer)[4095] = 0
assert.equal(of(), empty)

const core = new WebAssembly.Module(read("core.wasm"))
const imports = {}
for (const { module, name } of WebAssembly.Module.imports(core)) {
  assert.ok(["wasi_snapshot_preview1", "rtex"].includes(module), module)
  imports[module] ??= {}
  imports[module][name] = () => 0
}
const { exports } = new WebAssembly.Instance(core, imports)
exports._initialize?.()
const text = new Uint8Array(exports.memory.buffer, exports.rtex_version(), 16)
assert.match(Buffer.from(text).toString("latin1"), /^\d+\.\d+\.\d+\0/)
console.log("The engine runs")
