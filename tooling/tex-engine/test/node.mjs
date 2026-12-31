// Typesets a whole book and writes digests of its page lists, links and files
// to OUT/BOOK.txt, for compare.mjs.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { book, run } from "./book.mjs"
import { fixture } from "./fixture.mjs"

const [out, fixtures, name, mode] = process.argv.slice(2)
const draft = mode === "draft"
const read = fixture(out, fixtures)
const { default: create } = await import(join(out, "luatex.mjs"))
const h = await book({ name, draft }, read, create)
const hash = (b) => createHash("sha256").update(b).digest("hex")
const result = ["input " + hash(read(name + ".bin"))]

// Rebuild the auxiliary files from the writes that the engine reports.
const lists = new Map()
const list = /\.(aux|toc|lof|lot|out)$/
for (const name of h.m.FS.readdir("/doc")) {
  const path = "/doc/" + name
  if (list.test(path)) lists.set(path, h.m.FS.readFile(path))
}
const stats = run(h, Infinity, ({ page, writes }) => {
  for (const event of page?.writes ?? writes ?? []) {
    const { path, bytes, at } = event
    if (!list.test(path)) continue
    if (event.truncate) lists.set(path, new Uint8Array())
    else {
      const old = lists.get(path) ?? new Uint8Array()
      const next = new Uint8Array(Math.max(old.length, at + bytes.length))
      next.set(old)
      next.set(bytes, at)
      lists.set(path, next)
    }
  }
  if (!page) return
  const targets = [page.links, page.destinations, page.unsupported]
  // Only where there is one, so the other pages keep their hash.
  if (page.unfollowed) targets.push(page.unfollowed)
  const digests = [page.bytes, JSON.stringify(targets)].map((x) =>
    hash(x).slice(0, 16)
  )
  result.push(`page ${page.number} ${digests.join(" ")}`)
})
for (const file of h.m.FS.readdir("/doc").sort()) {
  if (!list.test(file) && !file.endsWith(".pdf")) continue
  const digest = hash(h.m.FS.readFile(file))
  result.push(`file ${file} ${digest}`)
  if (list.test(file))
    assert.equal(hash(lists.get("/doc/" + file)), digest, file)
}
writeFileSync(
  join(out, name + (draft ? "-draft" : "") + ".txt"),
  result.join("\n") + "\n"
)
console.log(name, draft ? "draft" : "", stats)
