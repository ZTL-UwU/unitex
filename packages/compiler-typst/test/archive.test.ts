import { gzipSync } from "node:zlib"

import { expect, test } from "vitest"

import { unpack, type ArchiveLimits } from "../src/archive.ts"
import { header, join, tar } from "./tar.ts"

const limits: ArchiveLimits = { bytes: 100_000, files: 10 }
const gzip = (data: Uint8Array) => new Uint8Array(gzipSync(data))
const bytes = (text: string) => new TextEncoder().encode(text)

const read = async (archive: Uint8Array, use = limits) =>
  Object.fromEntries(
    Array.from(await unpack(gzip(archive), use), ([path, content]) => [
      path,
      new TextDecoder().decode(content),
    ])
  )

test("reads files, with and without a leading ./", async () => {
  const files = { "./typst.toml": "a", "src/lib.typ": "é".repeat(400), e: "" }
  expect(await read(tar(files))).toEqual({
    "typst.toml": "a",
    "src/lib.typ": "é".repeat(400),
    e: "",
  })
})

test("leaves out names that point outside", async () => {
  const files = {
    "/etc/passwd": "1",
    "../up": "2",
    "a/../../up": "3",
    "a\\b": "4",
    "a/..": "5",
    fine: "6",
  }
  expect(await read(tar(files))).toEqual({ fine: "6" })
})

test("leaves out links and folders", async () => {
  // Hard link, symbolic link, device and folder.
  for (const type of ["1", "2", "3", "5"]) {
    expect(await read(tar({ link: "" }, type))).toEqual({})
  }
})

test("reads long names, in both ways of writing them", async () => {
  const long = `${"folder/".repeat(30)}file.typ`
  const record = ` path=${long}\n`
  const length = record.length + 3
  const pax = tar({ meta: `${length}${record}` }, "x").slice(0, -1024)
  const gnu = tar({ "././@LongLink": `${long}\0` }, "L").slice(0, -1024)
  const file = tar({ short: "content", next: "other" })
  for (const before of [pax, gnu]) {
    expect(await read(join([before, file]))).toEqual({
      [long]: "content",
      next: "other",
    })
  }
})

test("a long name is checked too", async () => {
  const gnu = tar({ "././@LongLink": "../../up\0" }, "L").slice(0, -1024)
  expect(await read(join([gnu, tar({ short: "content" })]))).toEqual({})
})

test("stops when the content is too large", async () => {
  // Compresses to almost nothing.
  const bomb = gzip(new Uint8Array(50_000_000))
  expect(bomb.length).toBeLessThan(limits.bytes)
  await expect(unpack(bomb, limits)).rejects.toMatchObject({
    problem: "too-large",
  })
})

test("stops at too many files", async () => {
  const files = Object.fromEntries(
    Array.from({ length: 11 }, (_, i) => [`file${i}`, ""])
  )
  await expect(read(tar(files))).rejects.toMatchObject({ problem: "too-large" })
})

test("refuses what is damaged", async () => {
  const good = tar({ a: "content" })
  const wrongSum = good.slice()
  wrongSum[0] = 66
  const cutOff = join([header("a", 5000, "0"), bytes("short")])
  const cases = [
    () => unpack(new Uint8Array(bytes("<!doctype html>")), limits),
    () => unpack(gzip(good).slice(0, 40), limits),
    () => read(wrongSum),
    () => read(join([cutOff, new Uint8Array(600)])),
    () => read(tar({ meta: "nonsense" }, "x")),
  ]
  for (const attempt of cases) {
    await expect(attempt()).rejects.toMatchObject({ problem: "damaged" })
  }
})
