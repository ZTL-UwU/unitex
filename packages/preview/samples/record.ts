/**
 * Records what the Typst compiler sends to the viewer, and the PDFs that belong
 * to it. The sample page and the tests show them, so they need no compiler.
 * Run it again after changing document.typ or the version of typst.ts:
 *
 *   node packages/preview/samples/record.ts
 */
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import init, {
  TypstCompilerBuilder,
  type TypstCompileWorld,
} from "@myriaddreamin/typst-ts-web-compiler"

const here = import.meta.dirname
const fonts = join(
  dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")),
  "standard_fonts"
)
const source = readFileSync(join(here, "document.typ"), "utf8")
const steps = ["start", "edit", "grow", "insert"]

await init()
const builder = new TypstCompilerBuilder()
builder.set_dummy_access_model()
for (const style of ["Regular", "Bold"]) {
  await builder.add_raw_font(
    readFileSync(join(fonts, `LiberationSans-${style}.ttf`))
  )
}
const compiler = await builder.build()
const server = compiler.create_incr_server()

function compile(
  step: string,
  build: (world: TypstCompileWorld) => { result?: Uint8Array }
) {
  compiler.add_source(
    "/main.typ",
    source.replace('step = "start"', `step = "${step}"`)
  )
  const world = compiler.snapshot("/", "/main.typ")
  const { diagnostics } = world.compile(0, 3)
  if (diagnostics?.length) console.log(step, diagnostics)
  const { result } = build(world)
  world.free()
  if (!result) throw new Error(`${step} did not build`)
  return result
}
const record = (name: string, data: Uint8Array) => {
  writeFileSync(join(here, name), data)
  console.log(name, data.length)
}

// Only the first is whole. Each of the others changes the one before it.
for (const step of steps) {
  const vector = compile(step, (world) => world.incr_compile(server, 3))
  record(`${step}.typst`, vector)
  record(
    `${step}.pdf`,
    compile(step, (world) => world.get_artifact(1, 3))
  )
}
