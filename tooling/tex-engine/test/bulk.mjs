import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const { instance } = await WebAssembly.instantiate(
  readFileSync(process.argv[2])
)
const { memory, fill, copy } = instance.exports
for (const op of [fill, copy]) {
  const end = memory.buffer.byteLength
  const flags = new Uint8Array(memory.buffer, 1024, end / 256 + 1)
  flags.fill(0)
  op(end, 0, 0)
  op(end - 1, 0, 0)
  assert.ok(flags.every((x) => !x))
  op(end - 257, 0, 257)
  assert.deepEqual(Array.from(flags.slice(-4)), [0, 1, 1, 0])
}
