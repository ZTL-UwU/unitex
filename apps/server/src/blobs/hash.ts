import { createHash } from "node:crypto"
import { setImmediate as letOthersRun } from "node:timers/promises"

import type { ContentHash } from "@unitex/project-model"

const PART = 2 * 1024 * 1024

/**
 * As `hashContent` in project-model, for files of up to 50 MiB. Web Crypto
 * copies its input, and Bun keeps that copy until its next garbage collection.
 * The caller must not change the content meanwhile.
 */
export async function hashBytes(content: Uint8Array): Promise<ContentHash> {
  const hash = createHash("sha256")
  for (let start = 0; start < content.length; start += PART) {
    if (start) await letOthersRun()
    hash.update(content.subarray(start, start + PART))
  }
  return hash.digest("hex") as ContentHash
}
