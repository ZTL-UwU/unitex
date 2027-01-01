import type { Bytes } from "@unitex/project-model"

import { concat } from "./archive.ts"
import { cjkFont } from "./policy.ts"

export type DownloadProblem = "not-found" | "unreachable" | "too-large"
export type Download =
  { ok: true; data: Bytes } | { ok: false; problem: DownloadProblem }

/** Kept in memory for the next session and for a restarted worker. */
const maxKeptBytes = 128 * 2 ** 20
/** So that typing does not ask for a missing package with every key. */
const retryAfterMs = 5_000
const timeoutMs = 120_000

/** Files that never change. */
export class Downloads {
  readonly #entries = new Map<
    string,
    { download: Promise<Download>; bytes: number }
  >()

  get(url: string, maxBytes: number): Promise<Download> {
    const known = this.#entries.get(url)
    if (known) return known.download

    const entry = { download: fetchFile(url, maxBytes), bytes: 0 }
    this.#entries.set(url, entry)
    void entry.download.then((result) => {
      if (result.ok) {
        entry.bytes = result.data.length
        this.#dropOldest()
      } else setTimeout(() => this.#entries.delete(url), retryAfterMs)
    })
    return entry.download
  }

  #dropOldest() {
    let total = 0
    for (const [url, { bytes }] of [...this.#entries].reverse()) {
      total += bytes
      if (total > maxKeptBytes) this.#entries.delete(url)
    }
  }
}

/** Never rejects. */
async function fetchFile(url: string, maxBytes: number): Promise<Download> {
  try {
    const response = await fetch(url, {
      // A redirect could lead to another site.
      redirect: "error",
      integrity: url === cjkFont.url ? cjkFont.integrity : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status === 404) return { ok: false, problem: "not-found" }
    if (!response.ok || !response.body) {
      return { ok: false, problem: "unreachable" }
    }
    const chunks: Bytes[] = []
    let length = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return { ok: true, data: concat(chunks, length) }
      length += value.length
      if (length > maxBytes) {
        void reader.cancel().catch(() => {})
        return { ok: false, problem: "too-large" }
      }
      chunks.push(value)
    }
  } catch {
    return { ok: false, problem: "unreachable" }
  }
}
