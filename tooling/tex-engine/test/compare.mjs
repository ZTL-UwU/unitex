// Compares what node.mjs wrote for a book with the expected digests, or with
// what another engine gave: compare.mjs OUT BOOK [OTHER_OUT]. A line of a page
// has its number and the digests of its list and of its links and destinations.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const [out, name, other = join(import.meta.dirname, "expected")] =
  process.argv.slice(2)
const lines = (folder, file) =>
  readFileSync(join(folder, file + ".txt"), "utf8").split("\n")
const expected = lines(other, name)

function check(actual, expected, what) {
  const longer = actual.length < expected.length ? expected : actual
  const i = longer.findIndex((_, i) => actual[i] !== expected[i])
  assert.ok(i < 0, `${what}: expected ${expected[i]}, got ${actual[i]}`)
}
check(lines(out, name), expected, name)
if (existsSync(join(out, name + "-draft.txt"))) {
  // The PDF of a draft is empty.
  const text = (all) => all.filter((line) => !/^file \S+\.pdf /.test(line))
  check(text(lines(out, name + "-draft")), text(expected), name + " draft")
}
const pages = expected.filter((line) => line.startsWith("page ")).length
console.log(name, pages, "matching pages")
