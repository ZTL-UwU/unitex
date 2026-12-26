import { createHash } from "node:crypto"
import { gzipSync, gunzipSync } from "node:zlib"
import { expect, test } from "vitest"

import { bundle } from "./lookup.mjs"

test("two paths share one verified download, and a different engine fails before reading the index", () => {
  const sha = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex")
  const data = gzipSync("onetwo")
  const index = gzipSync(
    JSON.stringify([
      [
        sha(data),
        1,
        [
          ["/a/x.tex", 3],
          ["/b/x.tex", 3],
        ],
      ],
    ])
  )
  const manifest = Buffer.from(
    JSON.stringify({ schema: 1, engine: "a", index: sha(index) })
  )
  const objects = new Map(
    [data, index, manifest].map((bytes) => [sha(bytes), bytes])
  )
  const requests: string[] = []
  const open = (engine: string) =>
    bundle(
      sha(manifest),
      engine,
      (hash: string) => {
        requests.push(hash)
        return objects.get(hash)
      },
      sha,
      gunzipSync
    )
  expect(() => open("b")).toThrow(/different engine/)
  expect(requests).toEqual([sha(manifest)])
  const files = open("a")
  expect(files.read("/missing")).toBeUndefined()
  expect(files.read("/b/x.tex")?.toString()).toBe("two")
  expect(files.read("/a/x.tex")?.toString()).toBe("one")
  expect(requests.filter((hash) => hash === sha(data))).toHaveLength(1)
  objects.set(sha(data), Buffer.from("wrong"))
  expect(() => open("a").read("/a/x.tex")).toThrow(/Corrupt/)
})
