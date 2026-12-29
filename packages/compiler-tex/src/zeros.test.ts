import { test, expect } from "vitest"
import { createCodec } from "./zeros.ts"

test("packet coding round-trips all byte masks and packet sizes", () => {
  const codec = createCodec()
  for (let size = 256; size <= 65536; size += 256) {
    const bytes = codec.raw.subarray(0, size)
    for (let i = 0; i < size; i++)
      bytes[i] = (i >>> 3) & (1 << (i % 8)) ? (i % 255) + 1 : 0
    const original = bytes.slice()
    const length = codec.encode(size)
    expect(length).toBeLessThanOrEqual(size)
    bytes.fill(99)
    expect(codec.decode(size)).toBe(length)
    expect(bytes.every((v, i) => v === original[i])).toBe(true)
  }
  codec.raw.fill(42)
  expect(codec.encode(65536)).toBeGreaterThan(65536)
  codec.raw.fill(0)
  expect(codec.encode(65536)).toBe(8192)
})
