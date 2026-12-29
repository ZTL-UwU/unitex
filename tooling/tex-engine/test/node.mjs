import { fixture } from "./fixture.mjs"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import { book, run } from "./book.mjs"
const [out, fixtures, name, variant = "live", limit, draft] =
  process.argv.slice(2)
const read = fixture(out, fixtures)
const { default: create } = await import(
  join(out, variant === "host" ? "host.mjs" : "live.mjs")
)
const h = await book({ name, variant, draft: !!draft }, read, create)
const hash = (b) => createHash("sha256").update(b).digest("hex")
const pages = [],
  targets = []
const lists = new Map()
const list = /\.(aux|toc|lof|lot|out)$/
for (const name of h.m.FS.readdir("/doc")) {
  const path = "/doc/" + name
  if (list.test(path)) lists.set(path, h.m.FS.readFile(path))
}
const stats = run(h, +limit || Infinity, ({ page, record, writes }) => {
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
  pages.push(hash(page.bytes))
  if (page.links)
    targets.push([page.links, page.destinations, page.unsupported])
  if (page.number === 1)
    console.log(
      "first",
      record?.risks,
      record?.rows?.length,
      page.links?.slice(0, 1)
    )
})
const outputs = {}
for (const file of h.m.FS.readdir("/doc"))
  if (/\.(aux|toc|lof|lot|out|pdf)$/.test(file))
    outputs[file] = hash(h.m.FS.readFile(file))
if (variant !== "host")
  for (const [file, digest] of Object.entries(outputs))
    if (list.test(file))
      assert.equal(hash(lists.get("/doc/" + file)), digest, file)
const label = name + "-" + variant + (draft ? "-draft" : "")
writeFileSync(
  join(out, label + ".json"),
  JSON.stringify({ pages, outputs, targets })
)
console.log(label, stats, outputs[h.main.replace(/tex$/, "pdf")])
