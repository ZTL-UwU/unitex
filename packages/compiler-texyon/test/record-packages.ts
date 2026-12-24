/**
 * Makes packages.ttb: the files of TeX Live 2026 that the samples and tests
 * need and that are not in the engine's own pack. Then no test needs a network.
 *
 *     node test/record-packages.ts
 */
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync, gzipSync } from "node:zlib"

import {
  parseTtbHeader,
  TtbIndex,
} from "../node_modules/@texyon/wasm/dist/ttb.js"
import { sampleFiles, samples } from "./samples.ts"

const url = "https://bundles.texyon.org/texlive2026.ttb"
/** Documents that need more than the samples do. */
const documents = {
  "times.tex": String.raw`\documentclass{article}\usepackage{times}\begin{document}Text in a virtual font\end{document}`,
}

// Blocking, because the engine asks in the middle of its work.
const range = (offset: number, length: number) =>
  execFileSync(
    "curl",
    ["-sf", "-H", `Range: bytes=${offset}-${offset + length - 1}`, url],
    { maxBuffer: 2 ** 28 }
  )

const header = parseTtbHeader(range(0, 66))
const index = TtbIndex.parse(
  gunzipSync(range(header.indexOffset, header.indexGzLength)).toString()
)
const files = new Map<string, Buffer>()
const recorder = {
  read(name: string): Uint8Array | null {
    const at = index.resolve(name)
    if (!at) return null
    const known = files.get(name) ?? gunzipSync(range(at.offset, at.gzLength))
    files.set(name, known)
    return new Uint8Array(known)
  },
}

const { open } = await import("./setup.ts")
const bundle = recorder as never
for (const { folder } of samples) {
  const session = await open(sampleFiles(folder), { bundle })
  await session.compile()
  await session.session.export()
}
for (const [main, source] of Object.entries(documents)) {
  const session = await open({ [main]: source }, { main, bundle })
  await session.compile()
  await session.session.export()
}

const blobs: Buffer[] = [Buffer.alloc(66)]
let offset = 66
const lines = [
  "[DEFAULTSEARCH]",
  "main",
  "[SEARCH:main]",
  "/files/",
  "[FILELIST]",
]
for (const [name, data] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const zipped = gzipSync(data, { level: 9 })
  const sum = createHash("sha256").update(data).digest("hex")
  lines.push(`${offset} ${zipped.length} ${data.length} ${sum} files/${name}`)
  blobs.push(zipped)
  offset += zipped.length
}
const list = Buffer.from(`${lines.join("\n")}\n`)
const zippedList = gzipSync(list)
const start = blobs[0]!
start.write("tectonicbundle")
start.writeUInt32LE(1, 14)
start.writeBigUInt64LE(BigInt(offset), 18)
start.writeUInt32LE(zippedList.length, 26)
start.writeUInt32LE(list.length, 30)
writeFileSync(
  join(import.meta.dirname, "packages.ttb"),
  Buffer.concat([...blobs, zippedList])
)
for (const [name, data] of files) console.log(name, data.length)
