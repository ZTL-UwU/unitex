// Retained V8 heap after the JSON and the download buffers are gone.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { chromium } from "playwright"
import { lookup } from "./lookup.mjs"

const read = (name) => readFileSync(join(process.argv[2], name))
const manifest = JSON.parse(read(read("version").toString().trim()))
const json = gunzipSync(read(manifest.index)).toString()
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  const session = await page.context().newCDPSession(page)
  async function heap() {
    await session.send("HeapProfiler.collectGarbage")
    return (await session.send("Runtime.getHeapUsage")).usedSize
  }
  const before = await heap()
  await page.evaluate(`globalThis.lookup = ${lookup.toString()}`)
  const count = await page.evaluate((text) => {
    globalThis.entries = globalThis.lookup(JSON.parse(text))
    return globalThis.entries.size
  }, json)
  console.log(
    browser.version(),
    count,
    "entries, retained bytes:",
    (await heap()) - before
  )
} finally {
  await browser.close()
}
