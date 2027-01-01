import { createHash } from "node:crypto"

import type { BlobStore, Bytes, ContentHash } from "@unitex/project-model"

/** A store that can also send a file without having all of it in memory. */
export interface FileStore extends BlobStore {
  /**
   * The content in parts, read only as fast as it is taken. Nothing has checked
   * it yet, unlike with `get`, so pass it through `checkedParts`. Read it to
   * its end or cancel it.
   */
  read(hash: ContentHash): Promise<ReadableStream<Bytes> | null>
  /** If browsers can get files from the store without this server. */
  links?: {
    /** Where all links lead to, for the page's policy. */
    origin: string
    /** Lets whoever has it read this one file, for a minute. */
    to(hash: ContentHash): Promise<string>
  }
}

/** Makes a stream of `next`, which returns null at the end. */
export function streamOf(
  next: () => Promise<Bytes | null>,
  /** Called once: at the end, after an error or if nobody wants the rest. */
  close: () => unknown
): ReadableStream<Bytes> {
  let isClosed = false
  const closeOnce = async () => {
    if (isClosed) return
    isClosed = true
    await close()
  }
  return new ReadableStream<Bytes>(
    {
      async pull(controller) {
        try {
          const part = await next()
          if (isClosed) return
          if (part) return controller.enqueue(part)
          await closeOnce()
          controller.close()
        } catch (error) {
          if (isClosed) return
          await closeOnce()
          throw error
        }
      },
      cancel: closeOnce,
    },
    { highWaterMark: 0 }
  )
}

/**
 * Passes a file on, and fails if it is damaged. The last part only goes out
 * once all of it is right, so a damaged file never arrives complete.
 */
export function checkedParts(
  parts: ReadableStream<Bytes>,
  { hash, size }: { hash: ContentHash; size: number }
): ReadableStream<Bytes> {
  const reader = parts.getReader()
  const hashed = createHash("sha256")
  let length = 0
  let held: Bytes | null = null
  let isChecked = false
  const damaged = () => new Error(`Stored file ${hash} is damaged`)

  const next = async (): Promise<Bytes | null> => {
    if (isChecked) return null
    for (;;) {
      const { done, value } = await reader.read()
      const ready = held
      if (done) {
        if (length !== size || hashed.digest("hex") !== hash) throw damaged()
        isChecked = true
        return ready
      }
      // It would push out the last part before the check.
      if (value.byteLength === 0) continue
      held = value
      length += value.byteLength
      if (length > size) throw damaged()
      hashed.update(value)
      if (ready) return ready
    }
  }
  return streamOf(next, () => reader.cancel().catch(() => {}))
}
