import { z } from "zod"

import type { Brand } from "./brand.ts"

/**
 * Binary data, everywhere. `Blob` needs DOM types and does not cross every
 * transport. The buffer is never shared memory, so `new Blob([bytes])` and
 * Node's file functions both take it.
 */
export type Bytes = Uint8Array<ArrayBuffer>

/** Accepts subclasses such as Node's `Buffer`, and arrays from another realm. */
export const bytesSchema = z.custom<Bytes>(
  (value) => Object.prototype.toString.call(value) === "[object Uint8Array]",
  "Expected a Uint8Array"
)

/** The SHA-256 of a file's bytes, as 64 lower-case hexadecimal digits. */
export type ContentHash = Brand<string, "ContentHash">
export const contentHashSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "Not a SHA-256 hash")
  .transform((hash) => hash as ContentHash)

// This package has neither DOM nor Node types. Both provide Web Crypto.
declare const crypto: {
  subtle: { digest(name: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> }
}

/**
 * Names content. Browsers offer Web Crypto only on HTTPS and on localhost, so
 * this fails on a server reached over plain HTTP.
 */
export async function hashContent(content: Uint8Array): Promise<ContentHash> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", content))
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"))
  return hex.join("") as ContentHash
}
