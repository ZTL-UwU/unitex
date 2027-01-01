import { createHash } from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"

import { expect, test, vi } from "vitest"

import { publish } from "./upload.mjs"

test("only the manifest goes in the last copy, and only after success", ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "upload-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  function add(bytes: Buffer) {
    const hash = createHash("sha256").update(bytes).digest("hex")
    writeFileSync(join(folder, hash), bytes)
    return hash
  }
  const file = add(Buffer.from("hello"))
  const licences = add(gzipSync("{}"))
  const index = add(gzipSync(JSON.stringify([[file, 0, [["a", 5]]]])))
  const version = add(
    Buffer.from(JSON.stringify({ schema: 1, index, licences }))
  )
  writeFileSync(join(folder, "version"), version + "\n")
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  onTestFinished(() => warn.mockRestore())
  const calls: string[] = []
  publish(
    folder,
    "remote:bucket",
    (command: string, args: string[], options: { input: string }) => {
      expect(command).toBe("rclone")
      expect(args).toContain("--checksum")
      expect(args).toContain(
        "Cache-Control: public, max-age=31536000, immutable"
      )
      calls.push(options.input)
    }
  )
  expect(calls).toEqual([
    [index, licences, file, ""].join("\n"),
    version + "\n",
  ])
  expect(warn.mock.calls).toEqual([["The folder has no format for unitex TeX"]])
  let attempts = 0
  const fail = () => {
    attempts++
    throw new Error("stopped")
  }
  expect(() => publish(folder, "remote:bucket", fail)).toThrow("stopped")
  expect(attempts).toBe(1)

  // The format of our own engine, with the rest or alone.
  const format = add(Buffer.from("format"))
  const copies: string[] = []
  const note = (_: string, _args: string[], options: { input: string }) =>
    void copies.push(options.input)
  warn.mockClear()
  publish(folder, "remote:bucket", note, { format })
  expect(warn).not.toHaveBeenCalled()
  expect(copies.splice(0)).toEqual([
    [index, licences, file, format, ""].join("\n"),
    version + "\n",
  ])
  const onlyFormat = true
  publish(folder, "remote:bucket", note, { format, onlyFormat })
  expect(copies).toEqual([format + "\n"])
  writeFileSync(join(folder, format), "changed")
  expect(() =>
    publish(folder, "remote:bucket", fail, { format, onlyFormat })
  ).toThrow("Corrupt object")
  rmSync(join(folder, format))
  expect(() =>
    publish(folder, "remote:bucket", fail, { format, onlyFormat })
  ).toThrow("no format")
  expect(attempts).toBe(1)

  writeFileSync(join(folder, file), "changed")
  expect(() => publish(folder, "remote:bucket", fail)).toThrow("Corrupt object")
  expect(attempts).toBe(1)
})
