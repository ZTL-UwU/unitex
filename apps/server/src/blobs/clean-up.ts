import type { BlobStore, ContentHash } from "@unitex/project-model"

/** `Lock` is what `exclusively` hands on to `isUsed`, such as a transaction. */
export interface DeleteUnusedBlobsOptions<Lock> {
  isUsed(hash: ContentHash, lock: Lock): Promise<boolean>
  /**
   * Files stored at or after this timestamp (ms since 1970, UTC) are kept.
   * Leave a margin of at least a day, because S3 timestamps have whole-second
   * resolution and come from another server's clock.
   */
  olderThan: number
  /**
   * Runs `work` while nobody else can start to use or delete `hash` (for
   * example via a per-hash database lock also taken by uploads). Both `isUsed` and
   * `delete` run inside this lock so a file referenced while `isUsed`
   * is in flight cannot be deleted.
   */
  exclusively(
    hash: ContentHash,
    work: (lock: Lock) => Promise<void>
  ): Promise<void>
}

export interface CleanUpResult {
  deleted: number
  kept: number
}

/**
 * Deletes files older than `olderThan` that are no longer used. Stops
 * immediately without deleting further files if `isUsed` rejects.
 */
export async function deleteUnusedBlobs<Lock>(
  store: BlobStore,
  { isUsed, olderThan, exclusively }: DeleteUnusedBlobsOptions<Lock>
): Promise<CleanUpResult> {
  if (!Number.isFinite(olderThan)) {
    throw new RangeError("olderThan must be a finite timestamp")
  }

  let deleted = 0
  let kept = 0

  for await (const file of store.list()) {
    if (!(file.storedAt < olderThan)) {
      kept++
      continue
    }
    await exclusively(file.hash, async (lock) => {
      if (await isUsed(file.hash, lock)) {
        kept++
      } else {
        await store.delete(file.hash)
        deleted++
      }
    })
  }

  return { deleted, kept }
}
