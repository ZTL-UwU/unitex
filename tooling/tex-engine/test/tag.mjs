import assert from "node:assert/strict"
import { join } from "node:path"
import { book } from "./book.mjs"
import { fixture } from "./fixture.mjs"

const [out, fixtures, name] = process.argv.slice(2)
const { default: create } = await import(join(out, "luatex.mjs"))
let armed = false,
  lines
const h = await book(
  {
    name,
    onParagraph: (p) => {
      lines = p
    },
  },
  fixture(out, fixtures),
  create
)
for (let first = true; ; first = false) {
  const { page, reason } = h.step(first)
  assert.notEqual(reason, "end", "paragraph never reached a page")
  if (!page) continue
  if (!armed) {
    h.m._host_arm(123)
    armed = true
  } else if (page.tag) {
    assert.equal(lines.tag, 123)
    assert.equal(page.tag, 123)
    for (const bytes of [lines.bytes, page.bytes])
      assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), "RTDL")
    console.log(
      name,
      "paragraph",
      lines.bytes.length,
      "bytes on page",
      page.number
    )
    break
  }
}
