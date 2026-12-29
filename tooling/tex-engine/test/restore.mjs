import { fixture } from "./fixture.mjs"
import { join } from "node:path"
import { book } from "./book.mjs"
import { replay } from "./replay.mjs"
const [out, fixtures, name, count, limit] = process.argv.slice(2)
const read = fixture(out, fixtures)
const { default: create } = await import(join(out, "luatex.mjs"))
const h = await book({ name, paragraphs: true }, read, create)
function check(shadow, heap, page) {
  if (Buffer.compare(shadow, heap)) {
    let i = 0
    while (shadow[i] === heap[i]) i++
    throw Error("unmarked at " + i + " after " + page)
  }
}
console.log(name, replay(h, name, +count || 334, +limit || Infinity, check))
