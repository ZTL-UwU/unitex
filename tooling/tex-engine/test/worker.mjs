import { book, run } from "./book.mjs"
import { replay } from "./replay.mjs"

self.onmessage = async ({ data }) => {
  try {
    const { variant, name, samples, limit } = data
    const { default: create } = await import(
      variant === "host" ? "/host.mjs" : "/live.mjs"
    )
    const read = async (p) => {
      const response = await fetch("/" + p)
      if (!response.ok) throw Error("Missing " + p)
      return new Uint8Array(await response.arrayBuffer())
    }
    const h = await book({ ...data, paragraphs: !!samples }, read, create)
    self.postMessage(samples ? replay(h, name, samples, limit) : run(h, limit))
  } catch (e) {
    self.postMessage({ error: e.message + "\n" + e.stack })
  }
}
