/** How Tinymist wants files that it cannot read itself. */
export type FileResult =
  { type: "ok"; content: string } | { type: "err"; error: string }

/** Null for a file that only has to exist. */
export function contentOf(bytes: Uint8Array | null): FileResult {
  let binary = ""
  const step = 0x8000
  for (let at = 0; bytes && at < bytes.length; at += step) {
    binary += String.fromCharCode(...bytes.subarray(at, at + step))
  }
  return { type: "ok", content: btoa(binary) }
}
