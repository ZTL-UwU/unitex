import type { BlobStore, ContentHash } from "@unitex/project-model"

export interface DeleteUnusedBlobsOptions {
  isUsed(hash: ContentHash): Promise<boolean>
  /**
   * Files stored at or after this timestamp (ms since 1970, UTC) are kept.
   * Leave a margin of at least a day, because S3 timestamps have whole-second
   * resolution and come from another server's clock.
   */
  olderThan: number
  /**
   * Runs `work` while nobody else can store or delete `hash` (for example via
   * a per-hash database lock also taken by uploads). Both `isUsed` and
   * `delete` run inside this lock so a file re-stored and referenced while
   * `isUsed` is in flight cannot be deleted.
   */
  exclusively(hash: ContentHash, work: () => Promise<void>): Promise<void>
}

export interface CleanUpResult {
  deleted: number
  kept: number
}

/**
 * Deletes files older than `olderThan` that are no longer used. Stops
 * immediately without deleting further files if `isUsed` rejects.
 */
export async function deleteUnusedBlobs(
  store: BlobStore,
  { isUsed, olderThan, exclusively }: DeleteUnusedBlobsOptions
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
    await exclusively(file.hash, async () => {
      if (await isUsed(file.hash)) {
        kept++
      } else {
        await store.delete(file.hash)
        deleted++
      }
    })
  }

  return { deleted, kept }
}
