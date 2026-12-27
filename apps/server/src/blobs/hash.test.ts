import { expect, test } from "vitest"

import { hashContent } from "@unitex/project-model"

import { hashBytes } from "./hash.ts"

const PART = 2 * 1024 * 1024

test.each([0, 1, PART, PART + 1, 3 * PART])(
  "%d bytes have the same name as in the browser",
  async (size) => {
    // Every part differs, and it is a view into a larger buffer.
    const all = new Uint8Array(size + 2).map((_, i) => i ^ (i >> 16))
    const bytes = all.subarray(1, size + 1)
    expect(await hashBytes(bytes)).toBe(await hashContent(bytes))
  }
)
