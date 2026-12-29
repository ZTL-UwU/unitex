import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const [out, name] = process.argv.slice(2)
function result(variant) {
  return JSON.parse(readFileSync(join(out, name + "-" + variant + ".json")))
}
const original = result("host"),
  live = result("live")
assert.deepEqual(live.pages, original.pages)
assert.deepEqual(live.outputs, original.outputs)
assert.equal(live.pages.length, { fpga: 263, howell: 177, hott: 462 }[name])
if (process.argv.includes("--draft")) {
  const draft = result("live-draft")
  assert.deepEqual(draft.pages, live.pages)
  assert.deepEqual(draft.targets, live.targets)
  for (const [path, digest] of Object.entries(live.outputs))
    if (!path.endsWith(".pdf")) assert.equal(draft.outputs[path], digest, path)
}
console.log(name, live.pages.length, "matching pages")
