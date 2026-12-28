import { fixture } from "./fixture.mjs"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createHash } from "node:crypto"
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
const stats = run(h, +limit || Infinity, ({ page, record }) => {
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
const label = name + "-" + variant + (draft ? "-draft" : "")
writeFileSync(
  join(out, label + ".json"),
  JSON.stringify({ pages, outputs, targets })
)
console.log(label, stats, outputs[h.main.replace(/tex$/, "pdf")])
