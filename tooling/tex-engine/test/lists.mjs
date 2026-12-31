// Lists of pages and paragraphs without TeX Live: boxes with every kind of node,
// made by lists.lua, and pages of a small document through pages.lua.
//
//     node lists.mjs OUT [folder with another page-list.lua]
//
// Compares with the digests in expected/lists.txt. With --print it prints them.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { attach } from "../protocol.mjs"

const print = process.argv.includes("--print")
const [out, lua = join(import.meta.dirname, "../tex")] = process.argv
  .slice(2)
  .filter((x) => x !== "--print")
const { default: create } = await import(pathToFileURL(join(out, "luatex.mjs")))
const module = new WebAssembly.Module(readFileSync(join(out, "luatex.wasm")))
Date.now = () => 1772323200000

function engine(main) {
  let log = ""
  const line = (x) => (log += x + "\n")
  const m = create({
    thisProgram: "/bin/luahbtex",
    stdin: () => null,
    print: line,
    printErr: line,
    instantiateWasm: (imports, done) =>
      done(new WebAssembly.Instance(module, imports), module),
    preRun: [(m) => Object.assign(m.ENV, { TEXINPUTS: ".", LUAINPUTS: "." })],
  })
  const { FS } = m
  FS.mkdir("/bin")
  FS.writeFile("/bin/luahbtex", "")
  FS.mkdir("/doc")
  FS.chdir("/doc")
  for (const file of readdirSync(lua))
    if (file.endsWith(".lua")) FS.writeFile(file, readFileSync(join(lua, file)))
  FS.writeFile(
    "lists.lua",
    readFileSync(join(import.meta.dirname, "lists.lua"))
  )
  FS.writeFile("main.tex", main)
  return { m, FS, log: () => log }
}
const args = ["--ini", "--interaction=nonstopmode", "--halt-on-error", "main"]
const start = String.raw`\catcode"7B=1 \catcode"7D=2 \catcode"23=6
\directlua{tex.enableprimitives("", tex.extraprimitives())}
\outputmode=1
`
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex")
const result = []

{
  // The page is for the box that is written at once, which begins the PDF.
  const { m, FS, log } = engine(
    start +
      String.raw`
\directlua{dofile("lists.lua")}
\shipout\hbox{}
\end`
  )
  assert.equal(m.callMain([...args]), 0, log())
  for (const line of FS.readFile("lists.txt", { encoding: "utf8" })
    .trim()
    .split("\n")) {
    const [name, size] = line.split(" ")
    const bytes = FS.readFile(name + ".bin")
    assert.equal(bytes.length, +size, name)
    result.push(`${name} ${size} ${digest(bytes)}`)
  }
}

{
  // What pages.lua needs of LaTeX, which calls one of the callbacks itself.
  const { m, log } = engine(
    start +
      String.raw`\directlua{
luatexbase = { new_attribute = function() return 77 end,
  add_to_callback = function(name, f)
    if name == "pre_shipout_filter" then shipping = f else callback.register(name, f) end
  end }
dofile("pages.lua")}
\hsize=100pt \vsize=50pt \parindent=0pt \tolerance=10000
\def\more{\vrule height 5pt width 30pt\hskip 3pt plus 1fil\penalty0 }
\output={\setbox0\vbox{\unvbox255}\directlua{shipping(tex.box[0])}\shipout\box0 }
\directlua{tex.host_wait()}\relax
\more\more\more\more\more\par
\more\more\par \vfil\penalty-10000
\more\par \vfil\penalty-10000
\end`
  )
  const pages = [],
    paragraphs = []
  const api = attach(m, {
    onPage: (page) => pages.push(page),
    onParagraph: (p) => paragraphs.push(p),
  })
  let step = api.step([...args])
  assert.equal(step.reason, "explicit", log())
  m._host_arm(5)
  while (step.reason !== "end") step = api.step()
  assert.equal(step.status, 0, log())
  assert.deepEqual(
    [paragraphs.map((p) => p.tag), pages.map((p) => p.tag)],
    [[5], [5, 0]],
    log()
  )
  for (const [i, { bytes }] of [...paragraphs, ...pages].entries())
    result.push(`document-${i} ${bytes.length} ${digest(bytes)}`)
}
process.exitCode = 0

if (print) console.log(result.join("\n"))
else {
  const file = join(import.meta.dirname, "expected/lists.txt")
  assert.deepEqual(result, readFileSync(file, "utf8").trim().split("\n"))
  console.log("The lists of", result.length, "boxes are as expected")
}
