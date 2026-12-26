/**
 * Runs the engine without TeX Live: a page with a rule, a pause between two
 * commands, and questions to the host during a long loop. Proves that it was put
 * together well. What it does with documents is tested elsewhere.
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

const page = String.raw`
\catcode"7B=1 \catcode"7D=2
\directlua{tex.enableprimitives("", tex.extraprimitives())}
\outputmode=1
\directlua{texio.write_nl("MARK before" .. string.char(10)) tex.host_wait()}
\directlua{for i = 1, 3000000 do end texio.write_nl("MARK after" .. string.char(10))}
\shipout\hbox{\vrule width 10pt height 20pt}
\end
`

function run() {
  const lines = []
  let ticks = 0
  const print = (line) => lines.push(line)
  const engine = create({
    thisProgram: "/bin/luahbtex",
    print,
    printErr: print,
    tick: () => (ticks++, 0),
    preRun: [
      ({ ENV }) =>
        Object.assign(ENV, { SOURCE_DATE_EPOCH: "1", TEXINPUTS: "." }),
    ],
    instantiateWasm: (imports, done) =>
      done(new WebAssembly.Instance(module, imports)),
  })
  assert.equal(engine.then, undefined, "the engine starts without a promise")
  engine.FS.mkdir("/bin")
  engine.FS.writeFile("/bin/luahbtex", "")
  engine.FS.writeFile("/page.tex", page)
  engine.FS.chdir("/")

  const text = () => lines.join("\n")
  engine.callMain(["--ini", "--interaction=nonstopmode", "page.tex"])
  assert.equal(engine._host_waits(), 1, text())
  assert.match(text(), /MARK before/)
  assert.doesNotMatch(text(), /MARK after/)
  try {
    engine._host_go_on()
  } catch (error) {
    // This is how a program ends in Emscripten.
    if (error?.name !== "ExitStatus") throw error
    assert.equal(error.status, 0, text())
  }
  assert.match(text(), /MARK after/)
  assert.ok(ticks > 0, "LuaTeX asks its host now and then")
  assert.equal(typeof engine.startAgain, "function")
  const pdf = engine.FS.readFile("/page.pdf")
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), "%PDF-")
  return Buffer.from(pdf).toString("latin1")
}
assert.equal(run(), run(), "two runs give the same PDF")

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
const names = WebAssembly.Module.exports(core).map(({ name }) => name)
assert.ok(names.includes("memory") && names.length > 1, names.join())
assert.ok(
  WebAssembly.Module.imports(core).every(
    ({ module }) => module === "wasi_snapshot_preview1" || module === "rtex"
  ),
  JSON.stringify(WebAssembly.Module.imports(core))
)
console.log("The engine runs")
