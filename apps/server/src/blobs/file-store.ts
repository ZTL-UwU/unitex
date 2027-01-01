import { createHash } from "node:crypto"

import type {
  BlobStore,
  Bytes,
  ContentHash,
  ProjectId,
  StoredBlob,
} from "@unitex/project-model"

/**
 * The files of all projects, each in a place of its own. With links, nobody here
 * has seen what someone uploaded. So the files of one project must never stand
 * in for those of another, also not if they say that they are the same.
 */
export interface FileStores {
  of(project: ProjectId): FileStore
  /** Every file that is stored, in no particular order. */
  list(): AsyncIterable<StoredFile>
  /** If there are links: where all of them lead to, for the page's policy. */
  linksOrigin?: string
}

export interface StoredFile extends StoredBlob {
  project: ProjectId
}

/** The files of one project. Either this server reads them, or the apps do. */
export type FileStore = DiskFileStore | LinkedFileStore

export interface DiskFileStore extends BlobStore {
  /**
   * The content in parts, read only as fast as it is taken. Nothing has checked
   * it yet, unlike with `get`, so pass it through `checkedParts`. Read it to
   * its end or cancel it.
   */
  read(hash: ContentHash): Promise<ReadableStream<Bytes> | null>
  links?: undefined
}

/** One that the apps reach without this server. */
export interface LinkedFileStore extends BlobStore {
  links: {
    /** Lets whoever has it read this one file, for a minute. */
    toRead(hash: ContentHash): Promise<string>
    /**
     * Lets whoever has it `PUT` this one file, for a minute, with just as many
     * bytes. Nobody checks that they have this hash, except whoever reads it.
     */
    toWrite(hash: ContentHash, size: number): Promise<string>
    /** Null if there is no such file. */
    sizeOf(hash: ContentHash): Promise<number | null>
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
